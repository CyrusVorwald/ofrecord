import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { connectionList, oauthClientList, permissionRules } from "@/lib/settings";
import { failure, json } from "@/testing/fixtures";
import {
  administrator,
  mockApi,
  people,
  phone,
  type Route,
  session,
  withShell,
} from "@/testing/stories";
import { ConnectionsPage } from "./connections";

type Connection = Output<"list-connections">["items"][number];
type Client = Output<"list-oauth-clients">["items"][number];
type Rules = Output<"list-permission-rules">;
const connection = (n: number, fields: Partial<Connection> = {}): Connection => ({
  oauth_client_id: `0190a000-0000-7000-8000-0000000000c${n}`,
  name: n === 1 ? "Claude Code" : "Codex",
  channel: n === 1 ? "mcp:claude-code" : "mcp:codex",
  access: "write",
  connected_at: "2026-10-01T09:00:00.000Z",
  last_used_at: "2026-10-14T09:00:00.000Z",
  ...fields,
});
const client = (n: number, fields: Partial<Client> = {}): Client => ({
  id: `0190a000-0000-7000-8000-0000000000c${n}`,
  client_id: `https://client-${n}.example/client.json`,
  kind: "metadata_document",
  name: n === 1 ? "Claude Code" : "Sentinel old client",
  channel: n === 1 ? "mcp:claude-code" : "mcp:old-client",
  redirect_uris: ["http://127.0.0.1:43123/callback"],
  access: "write",
  api_version: "2026-10-11",
  allowed_by_actor_id: people.ada.id,
  created_at: "2026-10-12T09:00:00.000Z",
  revoked_at: null,
  ...fields,
});
const rules: Rules = {
  rules: [],
  modes: [
    {
      layer: "organization",
      project_id: null,
      owner_actor_id: null,
      channel_kind: "mcp",
      modes: ["read_only", "draft_all"],
    },
    {
      layer: "person",
      project_id: null,
      owner_actor_id: people.ada.id,
      channel_kind: "assistant",
      modes: ["draft_all"],
    },
  ],
};
const member = session(people.ada, { organization: [], projects: {} });
const allowed = [client(1), client(2, { access: "read", revoked_at: "2026-10-13T09:00:00.000Z" })];
const queries = (items: Connection[], reader = member) => [
  [connectionList.queryKey, { items }],
  [permissionRules.queryKey, rules],
  [oauthClientList.queryKey, { items: allowed }],
  [keys.session(), reader],
];
let disconnected: string[] = [];
let sent: Record<string, unknown>[] = [];
let revoked: string[] = [];

const api =
  (writes: Route[] = []) =>
  () => {
    disconnected = [];
    sent = [];
    revoked = [];
    mockApi([
      ...writes,
      [
        /POST \/api\/v1\/connections\/[^/]+\/disconnect/,
        (request) => {
          disconnected.push(new URL(request.url).pathname.split("/")[4] ?? "");
          return json(200, { ended: 1 });
        },
      ],
      [
        /GET \/api\/v1\/connections/,
        () => json(200, { items: [connection(2, { access: "read" })], next_cursor: null }),
      ],
      [
        /POST \/api\/v1\/permission-modes/,
        (_r, body) => {
          sent.push(body);
          return json(200, { modes: [] });
        },
      ],
      [
        /POST \/api\/v1\/oauth-clients\/[^/]+\/revoke/,
        (request) => {
          const id = new URL(request.url).pathname.split("/")[4] ?? "";
          sent.push({ revoked: id });
          revoked.push(id);
          return json(200, client(1, { revoked_at: "2026-10-14T10:00:00.000Z" }));
        },
      ],
      [
        /POST \/api\/v1\/oauth-clients$/,
        (_r, body) => {
          sent.push(body);
          return json(201, client(3, { name: "Sentinel new client" }));
        },
      ],
      [/GET \/api\/v1\/permission-rules/, () => json(200, rules)],
      [
        /GET \/api\/v1\/oauth-clients/,
        () =>
          json(200, {
            items: allowed.map((c) =>
              revoked.includes(c.id) ? { ...c, revoked_at: "2026-10-14T10:00:00.000Z" } : c,
            ),
            next_cursor: null,
          }),
      ],
    ]);
  };

const meta = {
  title: "Settings/Connected clients",
  component: ConnectionsPage,
  parameters: {
    layout: "fullscreen",
    queries: queries([connection(1), connection(2, { access: "read" })]),
  },
  beforeEach: api(),
  decorators: [withShell],
} satisfies Meta<typeof ConnectionsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each client the reader connected, with what it may do and when it was connected and last used,
 * and Disconnect, named for it, under the sentence that says what a connected client does; then
 * what clients may do as the reader. A member sees no allowed clients.
 */
export const List: Story = {
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Connected clients" }));
    await expect(list.getByText("Claude Code")).toBeVisible();
    await expect(list.getByText(/Reads and drafts · Connected/)).toBeVisible();
    await expect(list.getByText(/Reads only · Connected/)).toBeVisible();
    // No control at rest, as Linear's settings rows: the row's menu shows under the pointer or focus.
    await expect(list.queryByRole("button", { name: /^Disconnect/ })).toBeNull();
    const menu = canvas.getByRole("button", { name: "Actions for Claude Code" });
    await expect(getComputedStyle(menu).opacity).toBe("0");
    menu.focus();
    await waitFor(() => expect(getComputedStyle(menu).opacity).toBe("1"));
    await expect(canvas.queryByRole("heading", { name: "Allowed clients" })).toBeNull();
  },
};

const body = within(document.body);

/**
 * Disconnect asks first in a dialog, then ends the client's tokens and leaves the list, focus going
 * on to the next client's menu (D-1).
 */
export const Disconnect: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Claude Code" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Disconnect" }),
    );
    const asked = await body.findByRole("alertdialog", { name: "Disconnect Claude Code?" });
    await expect(asked).toHaveAccessibleDescription(
      "It stops acting as you at once. To use it again, sign in to it again.",
    );
    await userEvent.click(within(asked).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(disconnected).toEqual([connection(1).oauth_client_id]));
    await waitFor(() =>
      expect(
        within(canvas.getByRole("list", { name: "Connected clients" })).queryByText("Claude Code"),
      ).toBeNull(),
    );
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Actions for Codex" })).toHaveFocus(),
    );
  },
};

/**
 * The last client disconnected, focus goes to the page's name: never into the modes below, whose
 * select saves as an arrow key changes it (D-1).
 */
export const DisconnectLast: Story = {
  parameters: { queries: queries([connection(1)]) },
  beforeEach: api([
    [/GET \/api\/v1\/connections/, () => json(200, { items: [], next_cursor: null })],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Actions for Claude Code" }));
    await userEvent.click(await body.findByRole("menuitem", { name: "Disconnect" }));
    const asked = await body.findByRole("alertdialog", { name: "Disconnect Claude Code?" });
    await userEvent.click(within(asked).getByRole("button", { name: "Disconnect" }));
    await waitFor(() =>
      expect(canvas.getByRole("heading", { level: 1, name: "Connected clients" })).toHaveFocus(),
    );
  },
};

/** With none, the page says what shows here. */
export const Empty: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(
        "No connected clients. When you connect an MCP client such as Claude Code, it shows here.",
      ),
    ).toBeVisible();
  },
};

/**
 * What clients may do as the reader: one select per channel, Apps apart, from what the
 * organization offers; choosing saves the reader's own mode at once.
 */
export const AsMe: Story = {
  play: async ({ canvas, userEvent }) => {
    const mine = within(canvas.getByRole("list", { name: "What clients may do as me" }));
    await expect(mine.getByRole("combobox", { name: "Mode for the assistant" })).toHaveValue(
      "draft_all",
    );
    const mcp = mine.getByRole("combobox", { name: "Mode for MCP clients" });
    await expect(
      within(mcp)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["As the project or organization sets", "Read only", "Draft every write"]);
    await userEvent.selectOptions(mcp, "read_only");
    await waitFor(() =>
      expect(sent).toEqual([{ layer: "person", channel_kind: "mcp", modes: ["read_only"] }]),
    );
  },
};

/**
 * An administrator's allowed clients: each with what it may do, its kind in words, and when it was
 * allowed or revoked; Revoke, asked first in a dialog, on a live one only. Revoking the last live
 * one leaves focus on Allow a client (D-1).
 */
export const AllowedClients: Story = {
  parameters: { queries: queries([connection(1)], administrator()) },
  play: async ({ canvas, userEvent }) => {
    const list = within(canvas.getByRole("list", { name: "Allowed clients" }));
    await expect(list.getByText(/Reads and drafts · MCP client · Allowed/)).toBeVisible();
    await expect(list.getByText(/Reads only · MCP client · Revoked/)).toBeVisible();
    await expect(
      list.queryByRole("button", { name: "Actions for Sentinel old client" }),
    ).toBeNull();
    await userEvent.click(list.getByRole("button", { name: "Actions for Claude Code" }));
    await userEvent.click(await within(document.body).findByRole("menuitem", { name: "Revoke" }));
    const asked = await body.findByRole("alertdialog", { name: "Revoke Claude Code?" });
    await expect(asked).toHaveAccessibleDescription(
      "Every member connected through it is signed out of it at once.",
    );
    await userEvent.click(within(asked).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(sent).toEqual([{ revoked: client(1).id }]));
    await waitFor(() =>
      expect(list.queryByRole("button", { name: "Actions for Claude Code" })).toBeNull(),
    );
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Allow a client" })).toHaveFocus(),
    );
  },
};

/** Allow a client takes the client id or metadata address and what it may do. */
export const AllowClient: Story = {
  parameters: { queries: queries([], administrator()) },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Allow a client" }));
    const form = within(await body.findByRole("form", { name: "Allow a client" }));
    await userEvent.type(
      form.getByRole("textbox", { name: "Client id or metadata address" }),
      "https://codex.example/client.json",
    );
    await userEvent.selectOptions(form.getByRole("combobox", { name: "May" }), "read");
    await userEvent.click(form.getByRole("button", { name: "Allow" }));
    await waitFor(() =>
      expect(sent).toEqual([{ client_id: "https://codex.example/client.json", access: "read" }]),
    );
    await waitFor(() => expect(body.queryByRole("dialog", { name: "Allow a client" })).toBeNull());
    await waitFor(() =>
      expect(canvas.getByRole("button", { name: "Allow a client" })).toHaveFocus(),
    );
  },
};

/** A client id the server refuses shows why under the field. */
export const AllowRefused: Story = {
  parameters: { queries: queries([], administrator()) },
  beforeEach: api([
    [
      /POST \/api\/v1\/oauth-clients$/,
      () =>
        json(
          400,
          failure("invalid", "Sentinel that is not a client.", {
            issues: [{ path: ["client_id"], message: "Sentinel that is not a client." }],
          }),
        ),
    ],
  ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Allow a client" }));
    const field = await body.findByRole("textbox", { name: "Client id or metadata address" });
    await userEvent.type(field, "nope");
    await userEvent.click(body.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(field).toHaveAccessibleDescription(/Sentinel that is not a client/));
  },
};

/** On a phone, which has no hover, the row's menu shows at rest, at the touch size. */
export const Phone: Story = {
  tags: ["touch"],
  globals: phone,
  play: async ({ canvas }) => {
    const menu = canvas.getByRole("button", { name: "Actions for Claude Code" });
    await expect(menu).toBeVisible();
    await expect(menu.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  },
};
