import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { json } from "@/testing/fixtures";
import { mockApi, people, session, withShell } from "@/testing/stories";
import { ConnectionsPage, connectionList } from "./connections";

type Connection = Output<"list-connections">["items"][number];
const connection = (n: number, fields: Partial<Connection> = {}): Connection => ({
  oauth_client_id: `0190a000-0000-7000-8000-0000000000c${n}`,
  name: n === 1 ? "Claude Code" : "Codex",
  channel: n === 1 ? "mcp:claude-code" : "mcp:codex",
  scope: "read write",
  connected_at: "2026-10-01T09:00:00.000Z",
  last_used_at: "2026-10-14T09:00:00.000Z",
  ...fields,
});
const member = session(people.ada, { organization: [], projects: {} });
const queries = (items: Connection[]) => [
  [connectionList.queryKey, { items }],
  [keys.session(), member],
];
let disconnected: string[] = [];

const meta = {
  title: "Settings/Connected clients",
  component: ConnectionsPage,
  parameters: {
    layout: "fullscreen",
    queries: queries([connection(1), connection(2, { scope: "read" })]),
  },
  beforeEach: () => {
    disconnected = [];
    mockApi([
      [
        /POST \/api\/v1\/connections\/[^/]+\/disconnect/,
        (request) => {
          disconnected.push(new URL(request.url).pathname.split("/")[4] ?? "");
          return json(200, { ended: 1 });
        },
      ],
      [
        /GET \/api\/v1\/connections/,
        () => json(200, { items: [connection(2, { scope: "read" })] }),
      ],
    ]);
  },
  decorators: [withShell],
} satisfies Meta<typeof ConnectionsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each client the reader connected, with what it may do and when it was connected and last used,
 * and Disconnect, named for it; Connected clients is under "Your account".
 */
export const List: Story = {
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Connected clients" }));
    await expect(list.getByText("Claude Code")).toBeVisible();
    await expect(list.getByText(/Reads and drafts · Connected/)).toBeVisible();
    await expect(list.getByText(/Reads only · Connected/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Disconnect Claude Code" })).toBeVisible();
  },
};

/** Disconnect is confirmed in place, then ends the client's tokens and leaves the list. */
export const Disconnect: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Disconnect Claude Code" }));
    await expect(
      canvas.getByText("Disconnect Claude Code. It stops acting as you at once."),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(disconnected).toEqual([connection(1).oauth_client_id]));
    await waitFor(() => expect(canvas.queryByText("Claude Code")).toBeNull());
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
