import type { Channel } from "@ofrecord/schemas";
import { channelName } from "@ofrecord/schemas/channel-words";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { oauthClientList } from "@/lib/settings";
import { memberList, projectList } from "@/lib/tables";
import { json } from "@/testing/fixtures";
import { rowStandardStories } from "@/testing/rows";
import {
  administrator,
  CASE_ID,
  directoryQuery,
  mockApi,
  PROJECT_ID,
  page,
  people,
  purchasing,
  withShell,
  withToaster,
} from "@/testing/stories";
import { AuditLogPage } from "./audit-log";

type Event = Output<"list-audit-events">["items"][number];

/** The Organization's one allowed client, Claude Code on `mcp:claude-code`. */
const claudeCode: Output<"list-oauth-clients">["items"][number] = {
  id: "0190a000-0000-7000-8000-0000000000c1",
  client_id: "https://claude.example/client.json",
  kind: "metadata_document",
  name: "Claude Code",
  channel: "mcp:claude-code",
  redirect_uris: ["http://127.0.0.1:43123/callback"],
  access: "write",
  api_version: "2026-10-11",
  allowed_by_actor_id: people.ada.id,
  created_at: "2026-10-12T09:00:00.000Z",
  revoked_at: null,
};
/**
 * A second allowed client whose name is as long as a name may be, 120 characters
 * (`oauth/clients.ts`), where a slug has at most 40.
 */
const longNamed: typeof claudeCode = {
  ...claudeCode,
  id: "0190a000-0000-7000-8000-0000000000c2",
  client_id: "https://grants.example/client.json",
  name: "Regional grants office intake assistant for subrecipient monitoring and single audit follow-up across the western states",
  channel: "mcp:grants-intake",
};
const event = (n: number, over: Partial<Event>): Event => ({
  id: `0190a000-0000-7000-8000-00000000060${n}`,
  kind: "role.granted",
  actor_id: people.ada.id,
  channel: "web",
  subject_kind: "role_grant",
  subject_id: `0190a000-0000-7000-8000-00000000070${n}`,
  affected_actor_id: people.rowan.id,
  detail: { role_id: "r", project_id: null, member_id: "0190a000-0000-7000-8000-0000000000d2" },
  project_id: null,
  subject_name: null,
  text: "Sentinel granted Approver in Purchasing to Rowan Reviewer.",
  occurred_at: new Date(Date.now() - n * 3_600_000).toISOString(),
  ...over,
});
const events = [
  event(1, {
    affected_actor_id: people.ada.id,
    text: "Sentinel granted Admin across the organization to Ada Approver.",
  }),
  event(2, {}),
  event(3, {
    kind: "sign_in.succeeded",
    actor_id: people.sam.id,
    affected_actor_id: null,
    channel: "web",
    text: "Sentinel signed in.",
  }),
  event(5, {
    kind: "check.overridden",
    subject_kind: "case",
    subject_id: CASE_ID,
    project_id: PROJECT_ID,
    subject_name: "Case 12",
    affected_actor_id: null,
    text: "Sentinel went past a held check.",
  }),
  event(4, {
    kind: "job_failed",
    actor_id: null,
    affected_actor_id: null,
    channel: "system",
    text: "Sentinel background work ran out of attempts.",
  }),
];
/** What the log's read answers: `events`, unless a story serves its own rows. */
let served: Event[] = events;
const auditor = () => {
  const s = administrator();
  return {
    ...s,
    permissions: {
      ...s.permissions,
      organization: [...s.permissions.organization, "org.audit.read"],
    },
  };
};
const asked: URLSearchParams[] = [];
let exported: Record<string, unknown>[] = [];
let savedViews: Record<string, unknown>[] = [];
const VIEW = "0190a000-0000-7000-8000-00000000b901";
const sharedView = {
  id: VIEW,
  name: "Own grants",
  definition: { kind: "role.granted", own: true },
  owner_actor_id: "0190a000-0000-7000-8000-0000000000aa",
  is_shared: true,
  created_at: "2026-10-20T09:00:00.000Z",
  updated_at: "2026-10-20T09:00:00.000Z",
  may_change: true,
};

/** The page's reads, with the Organization's client list holding `clients`. */
const queries = (clients: (typeof claudeCode)[]) => [
  [memberList.queryKey, page([])],
  [projectList.queryKey, page([purchasing()])],
  [oauthClientList.queryKey, page(clients)],
  directoryQuery,
  [keys.session(), auditor()],
];

const meta = {
  title: "Settings/Audit log",
  component: AuditLogPage,
  parameters: { layout: "fullscreen", queries: queries([claudeCode]) },
  beforeEach: () => {
    asked.length = 0;
    served = events;
    exported = [];
    savedViews = [];
    mockApi([
      [/GET \/api\/v1\/audit-events\/views/, () => json(200, page([sharedView]))],
      [
        /POST \/api\/v1\/audit-events\/views$/,
        (_r, body) => {
          savedViews.push(body as Record<string, unknown>);
          return json(201, { ...sharedView, ...(body as object), may_change: true });
        },
      ],
      [
        /GET \/api\/v1\/audit-events/,
        (request) => {
          const query = new URL(request.url).searchParams;
          asked.push(query);
          const own = query.get("own") === "true";
          return json(
            200,
            page(own ? served.filter((e) => e.affected_actor_id === e.actor_id) : served),
          );
        },
      ],
      [
        /POST \/api\/v1\/audit-events\/export/,
        (_r, body) => {
          exported.push(body as Record<string, unknown>);
          return json(202, { export_id: "e", count: 1204 });
        },
      ],
    ]);
  },
  decorators: [withShell, withToaster],
} satisfies Meta<typeof AuditLogPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Newest first, each row when, who, what in the server's sentence, and how; an act on the actor's
 * own item says so; the System reads as OfRecord.
 */
export const Log: Story = {
  play: async ({ canvas }) => {
    const list = within(await canvas.findByRole("list", { name: "Audit events" }));
    await expect(
      list.getByText("Sentinel granted Approver in Purchasing to Rowan Reviewer."),
    ).toBeVisible();
    await expect(list.getAllByText("Own item")).toHaveLength(1);
    await expect(list.getByText("Sam Lee")).toBeVisible();
    await expect(list.getAllByText("OfRecord").length).toBeGreaterThan(0);
    await expect(asked[0]?.get("direction")).toBe("desc");
  },
};

/**
 * On what (final review SA-3): the subject by name where the kind alone does not say it, a link
 * where it is shown, a case within its Project, a grant on its member's page; beside the row from
 * 768 px and its last line on a phone, never inside the row's own button.
 */
export const OnWhat: Story = {
  name: "On what",
  play: async ({ canvas }) => {
    const list = within(await canvas.findByRole("list", { name: "Audit events" }));
    const ofCase = list.getByRole("link", { name: "Case 12" });
    await expect(ofCase).toHaveAttribute("href", `/projects/purchasing/cases/${CASE_ID}`);
    await expect(ofCase).toBeVisible();
    await expect(ofCase.closest("[aria-expanded]")).toBeNull();
    await expect(list.getAllByRole("link", { name: "Role grant" })[0]).toHaveAttribute(
      "href",
      "/settings/members/0190a000-0000-7000-8000-0000000000d2",
    );
  },
};

/** On a phone On what is each row's last line, still a link. */
export const OnWhatOnAPhone: Story = {
  name: "On what, phone",
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const list = within(await canvas.findByRole("list", { name: "Audit events" }));
    const ofCase = list.getByRole("link", { name: "Case 12" });
    await expect(ofCase).toBeVisible();
    const row = list.getByText("Sentinel went past a held check.").closest("[aria-expanded]");
    await expect(ofCase.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      (row as HTMLElement).getBoundingClientRect().bottom - 1,
    );
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/**
 * How each act came, by the channel's name in the shared table: an import as Import, a connected
 * client by its name on the Organization's list, its slug in words when the list does not hold it,
 * an App as App (the Who column names which), never an id. A name of 120 characters keeps its row
 * one line at 1280 px, cut short with the whole name in its title.
 */
const cameBy: Channel[] = [
  "web",
  "import",
  "mcp:claude-code",
  "mcp:old-tool",
  "mcp:grants-intake",
  "app:expense-sync",
  "api",
];
const listedClients = [claudeCode, longNamed];

export const HowItCame: Story = {
  name: "How it came",
  parameters: { queries: queries(listedClients) },
  globals: { viewport: { value: "wide" } },
  beforeEach: () => {
    served = cameBy.map((channel, i) =>
      event(i + 1, { channel, affected_actor_id: null, text: `Sentinel act ${i + 1}.` }),
    );
  },
  play: async ({ canvas }) => {
    const list = within(await canvas.findByRole("list", { name: "Audit events" }));
    const how = new Map<Channel, HTMLElement>();
    for (const [i, channel] of cameBy.entries()) {
      const row = list.getByText(`Sentinel act ${i + 1}.`).closest("[aria-expanded]");
      const listed = listedClients.find((c) => c.channel === channel)?.name ?? null;
      const cell = within(row as HTMLElement).getByText(channelName(channel, listed));
      await expect(cell).toBeVisible();
      how.set(channel, cell);
    }
    const long = how.get(longNamed.channel) as HTMLElement;
    await expect(long.getBoundingClientRect().height).toBe(
      how.get("web")?.getBoundingClientRect().height,
    );
    await expect(long).toHaveAttribute("title", longNamed.name);
    await expect(list.getByText("Claude Code")).toBeVisible();
    await expect(list.getByText("old tool")).toBeVisible();
    await expect(list.queryByText("claude code")).toBeNull();
    await expect(list.queryByText(/MCP client|Portal|mcp:|app:/)).toBeNull();
  },
};

/** A member whose name is long enough to fill most of a phone row's first line beside When. */
const longWho = { id: "0190a000-0000-7000-8000-0000000000e9", name: "Bartholomew Okonkwo" };
/** The page's reads with `longWho` in the directory too, so their name resolves. */
const withLongWho = queries(listedClients).map((query) =>
  query === directoryQuery
    ? ([
        directoryQuery[0],
        {
          ...directoryQuery[1],
          items: [
            ...directoryQuery[1].items,
            {
              id: longWho.id,
              kind: "member" as const,
              display_name: longWho.name,
              disabled_at: null,
            },
          ],
        },
      ] as const)
    : query,
);
/** The 120-character name's rows: one by Ada, one by `longWho`. */
const longRows = () => [
  event(1, { channel: "web", affected_actor_id: null, text: "Sentinel act by web." }),
  event(2, { channel: longNamed.channel, affected_actor_id: null, text: "Sentinel act long." }),
  event(3, {
    channel: longNamed.channel,
    actor_id: longWho.id,
    affected_actor_id: null,
    text: "Sentinel act long, long who.",
  }),
];

/**
 * On a phone How is cut short too, on the row's first line beside When and Who, whatever Who's
 * length: it takes what is left of the line, the whole name in its title, and the page never
 * scrolls sideways.
 */
export const HowOnAPhone: Story = {
  name: "How, phone",
  parameters: { queries: withLongWho },
  globals: { viewport: { value: "phone" } },
  beforeEach: () => {
    served = longRows();
  },
  play: async ({ canvas }) => {
    const list = within(await canvas.findByRole("list", { name: "Audit events" }));
    const rowOf = (text: string) => list.getByText(text).closest("[aria-expanded]") as HTMLElement;
    const web = within(rowOf("Sentinel act by web.")).getByText("Web");
    await expect(
      within(rowOf("Sentinel act long, long who.")).getByText(longWho.name),
    ).toBeVisible();
    for (const text of ["Sentinel act long.", "Sentinel act long, long who."]) {
      const row = rowOf(text);
      const how = within(row).getByText(longNamed.name);
      const when = row.querySelector("time") as HTMLElement;
      await expect(how).toHaveAttribute("title", longNamed.name);
      await expect(how.getBoundingClientRect().height).toBe(web.getBoundingClientRect().height);
      await expect(
        Math.abs(how.getBoundingClientRect().top - when.getBoundingClientRect().top),
      ).toBeLessThanOrEqual(4);
    }
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/**
 * How in the opened row's details, plain text after When, so a reader on a touch screen, who has no
 * title to hover, reads the whole name.
 */
export const HowInDetails: Story = {
  name: "How in details",
  parameters: { queries: withLongWho },
  globals: { viewport: { value: "phone" } },
  beforeEach: () => {
    served = longRows();
  },
  play: async ({ canvas, userEvent }) => {
    const list = within(await canvas.findByRole("list", { name: "Audit events" }));
    const howIn = async (text: string) => {
      const row = list.getByText(text).closest("[aria-expanded]") as HTMLElement;
      await userEvent.click(row);
      await waitFor(() => expect(row).toHaveAttribute("aria-expanded", "true"));
      const term = within(row.closest("li") as HTMLElement).getByText("How", { selector: "dt" });
      return term.nextElementSibling as HTMLElement;
    };
    const long = await howIn("Sentinel act long.");
    await expect(long).toHaveTextContent(longNamed.name);
    await expect(long).toBeVisible();
    await expect(long).not.toHaveClass("font-mono");
    await expect(await howIn("Sentinel act by web.")).toHaveTextContent("Web");
  },
};

/** Enter opens a row's every field: its kind, what it is about, its id, and its detail. */
export const Opened: Story = {
  play: async ({ canvas, userEvent }) => {
    const list = within(await canvas.findByRole("list", { name: "Audit events" }));
    const row = list.getByText("Sentinel signed in.").closest("[aria-expanded]") as HTMLElement;
    row.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(row).toHaveAttribute("aria-expanded", "true"));
    await expect(canvas.getByText("sign_in.succeeded")).toBeVisible();
  },
};

let downloaded = 0;
/** The audit log's export, ready, as the server answers it. */
const readyExport = {
  id: "0190a000-0000-7000-8000-00000000e001",
  kind: "audit_log",
  filters: {},
  status: "ready",
  failure_reason: null,
  as_of: "2026-10-21T12:00:00.000Z",
  counts: { audit_events: 1204 },
  left_out: [],
  size_bytes: 1024,
  sha256: "9f2c4e1ab3d7".padEnd(64, "0"),
  ready_at: "2026-10-21T12:03:00.000Z",
  expires_at: "2026-10-28T12:03:00.000Z",
  requested_by_actor_id: "0190a000-0000-7000-8000-0000000000aa",
  filename: null,
  created_at: "2026-10-21T12:00:00.000Z",
};

/**
 * Export CSV is one press (admin walkthrough 9.3): it sends the filters shown at once, says how
 * many events the server counted, and follows the export in a toast whose Download saves it once
 * ready (final review I6).
 */
export const Export: Story = {
  beforeEach: () => {
    downloaded = 0;
    mockApi([
      [
        /POST \/api\/v1\/audit-events\/export/,
        (_r, body) => {
          exported.push(body as Record<string, unknown>);
          return json(202, { export_id: "0190a000-0000-7000-8000-00000000e001", count: 1204 });
        },
      ],
      // The one export, as watchExport reads it (final review I6), and the exports list.
      [/GET \/api\/v1\/exports\/[^/?]+$/, () => json(200, readyExport)],
      [/GET \/api\/v1\/exports/, () => json(200, page([readyExport]))],
      [
        /POST \/api\/v1\/exports\/[^/]+\/download$/,
        () => {
          downloaded++;
          return json(200, { download_url: "/files/audit-log.zip" });
        },
      ],
      [/GET \/api\/v1\/audit-events/, () => json(200, page(events))],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("list", { name: "Audit events" });
    await userEvent.click(canvas.getByRole("button", { name: "Export CSV" }));
    await expect(within(document.body).queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(exported).toEqual([{}]));
    // Followed in a toast, as every export the app waits on is, with Download once it is ready.
    const download = await within(document.body).findByRole("button", { name: "Download" });
    await userEvent.click(download);
    await waitFor(() => expect(downloaded).toBe(1));
  },
};

/**
 * Saved views (owner, 22 October), as a case list's: the Views menu opens one, its filters in the
 * address; Save as view keeps the filters shown, private unless shared with the log's readers.
 */
export const SavedViews: Story = {
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("list", { name: "Audit events" });
    await userEvent.click(canvas.getByRole("button", { name: "Views" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: /Own grants/ }),
    );
    await waitFor(() => expect(asked.at(-1)?.get("own")).toBe("true"));
    await expect(asked.at(-1)?.get("kind")).toBe("role.granted");
    await expect(canvas.getByRole("button", { name: "Own grants" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Own grants" }));
    await userEvent.click(
      await within(document.body).findByRole("menuitem", { name: "Save as view" }),
    );
    const form = within(within(document.body).getByRole("form", { name: "Save as view" }));
    await userEvent.type(form.getByRole("textbox", { name: "Name" }), "Grants I review");
    await userEvent.click(
      form.getByRole("checkbox", { name: "Share with everyone who reads the audit log" }),
    );
    await userEvent.click(form.getByRole("button", { name: "Save view" }));
    await waitFor(() =>
      expect(savedViews).toEqual([
        expect.objectContaining({
          name: "Grants I review",
          is_shared: true,
          definition: { kind: "role.granted", own: true },
        }),
      ]),
    );
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories(
  "Audit events",
  {},
  // Each row is its Collapsible's trigger, which names itself so.
  '[data-slot="collapsible-trigger"]',
);
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
