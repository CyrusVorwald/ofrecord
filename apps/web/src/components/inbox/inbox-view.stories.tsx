import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import type { InboxNotice, InboxRow } from "@/lib/inbox";
import { StandingsContext } from "@/lib/inbox-standings";
import { keys } from "@/lib/keys";
import { commentList, exportRow } from "@/lib/tables";
import { workCount } from "@/lib/work-count";
import { json } from "@/testing/fixtures";
import { expectRows } from "@/testing/rows";
import {
  assignmentRow,
  CASE_ID,
  caseQueries,
  comment,
  grants,
  mockApi,
  never,
  PROJECT_ID,
  page,
  people,
  previews,
  projectsQuery,
  storyCase,
} from "@/testing/stories";
import { InboxView } from "./inbox-view";

const notice = (fields: Partial<InboxNotice> = {}): InboxNotice => ({
  id: "0190a000-0000-7000-8000-0000000f0001",
  kind: "mentioned",
  created_at: "2026-09-26T15:01:00.000Z",
  unread: true,
  actor: { id: people.rowan.id, name: people.rowan.name, kind: "member" },
  reason: "Sentinel Rowan Reviewer mentioned you.",
  excerpt: null,
  comment_id: null,
  requirement: null,
  assignment_id: null,
  outcome: null,
  export: null,
  ...fields,
});

const OTHER = "0190a000-0000-7000-8000-000000000002";
const row = (fields: Partial<InboxRow> & Pick<InboxRow, "id">): InboxRow => ({
  case: {
    id: CASE_ID,
    project_id: PROJECT_ID,
    number: 12,
    title: "Laptops for the design team",
    process_name: "Purchase request",
    state: "active",
    overdue: false,
  },
  main: notice(),
  others: [],
  unread: true,
  done: false,
  snoozed_until: null,
  moved_to_inbox_at: "2026-09-26T15:01:00.000Z",
  marked_unread_at: null,
  ...fields,
});

const mention = row({
  id: `case:${CASE_ID}`,
  main: notice({ comment_id: comment(1).id }),
});
const decided = row({
  id: `case:${OTHER}`,
  case: {
    ...(mention.case as NonNullable<InboxRow["case"]>),
    id: OTHER,
    number: 13,
    state: "approved",
    title: "Desks for the annex",
  },
  main: notice({
    kind: "decided",
    unread: false,
    reason: "Sentinel Rowan Reviewer chose Approve.",
  }),
  unread: false,
  moved_to_inbox_at: "2026-09-25T15:01:00.000Z",
});
const snoozed = row({
  id: "case:0190a000-0000-7000-8000-000000000003",
  case: {
    ...(mention.case as NonNullable<InboxRow["case"]>),
    id: "0190a000-0000-7000-8000-000000000003",
    number: 14,
    title: "Chairs",
  },
  snoozed_until: "2026-10-30T09:00:00.000Z",
  moved_to_inbox_at: "2026-09-24T15:01:00.000Z",
});
const failed = row({
  id: "notice:0190a000-0000-7000-8000-0000000f0009",
  case: null,
  main: notice({
    kind: "job_failed",
    actor: null,
    reason: "Sentinel OfRecord could not read a file.",
  }),
  moved_to_inbox_at: "2026-09-23T15:01:00.000Z",
});
const rows = [mention, decided, snoozed, failed];
const pages = { hasNextPage: false, isFetchingNextPage: false, fetchNextPage: () => {} };

/** The case a row opens in the pane, with its comments. */
const openCase = () => [
  [keys.caseDetail(CASE_ID), storyCase()] as const,
  [
    commentList({ case_id: CASE_ID }).queryKey,
    { ...page([comment(1), comment(2)]), read_through: null },
  ] as const,
];

const meta = {
  title: "Inbox/Split",
  component: InboxView,
  parameters: {
    layout: "fullscreen",
    queries: [
      projectsQuery(),
      ...caseQueries(),
      [keys.inboxCount(), 3],
      [workCount().queryKey, 18],
      [workCount("overdue").queryKey, 7],
      ...openCase(),
    ],
  },
  globals: { viewport: { value: "wide" } },
  args: { rows, search: {}, more: pages },
  beforeEach: () =>
    mockApi([
      previews,
      [/^POST .*\/inbox\//, () => json(200, { groups: [] })],
      [/^POST .*\/read$/, () => json(200, {})],
    ]),
  decorators: [
    (Story) => (
      <SidebarProvider>
        <main id="main" tabIndex={-1} className="flex h-svh flex-1 flex-col">
          <Story />
        </main>
      </SidebarProvider>
    ),
  ],
} satisfies Meta<typeof InboxView>;
export default meta;
type Story = StoryObj<typeof meta>;

const links = (canvas: ReturnType<typeof within>) =>
  within(canvas.getByRole("region", { name: "Notices" })).getAllByRole("link");

/**
 * Each row two lines with no control on it, at rest or under the pointer: the unread dot, the
 * case's number and title, muted once read, the engine's reason; a snoozed row says until when, and
 * a notice about no case names itself. The pane counts what is unread.
 */
export const Loaded: Story = {
  play: async ({ canvas }) => {
    const [first, read, sleeping, system] = links(canvas) as HTMLElement[];
    await expect(within(first as HTMLElement).getByRole("img", { name: "Unread" })).toBeVisible();
    await expect(first).toHaveTextContent("Sentinel Rowan Reviewer mentioned you.");
    await expect(within(read as HTMLElement).queryByRole("img", { name: "Unread" })).toBeNull();
    await expect(read).toHaveTextContent("Approved");
    await expect(sleeping).toHaveTextContent(/Snoozed until/);
    await expect(system).toHaveTextContent("Sentinel OfRecord could not read a file.");
    // With one Project the number stands alone: no key, and its name is not said.
    await expect(first).toHaveAccessibleName(/^Unread\s*Case 12\s*Laptops/);
    await expect(within(first as HTMLElement).queryByTitle("Purchasing")).toBeNull();
    await userEvent.hover(first as HTMLElement);
    for (const link of links(canvas))
      await expect(within(link).queryAllByRole("button")).toHaveLength(0);
    await expect(canvas.getByText("3 unread notices")).toBeVisible();
    // What waits on the reader beside what is new (D-11), and the way to it.
    await expect(canvas.getByText(/^18 wait on you · 7 overdue\./)).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Open My work" })).toHaveAttribute(
      "href",
      "/work",
    );
  },
};

/**
 * The row standard for a two-line row (VS-1a): 56 px from 768 px, a snoozed one a line more, the
 * title 13 px at 500, read or unread, as Linear's Inbox rows are two lines; on a phone 16 px.
 */
export const RowStandardWide: Story = {
  name: "Row standard, wide",
  play: async ({ canvas }) => {
    await expectRows(links(canvas), { lines: "two" });
  },
};

/** On a phone each row is at least 44 px and its title 16 px (VS-2). */
export const RowStandardPhone: Story = {
  name: "Row standard, phone",
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    await expectRows(links(canvas), { lines: "two" });
  },
};

/**
 * The row the address chooses shows beside the list with a header bar of Follow, Snooze, and Done,
 * at the comment it is about, outlined in the accent and marked current.
 */
export const Selected: Story = {
  args: { search: { group: mention.id } },
  parameters: { url: `/?group=${encodeURIComponent(mention.id)}` },
  play: async ({ canvas }) => {
    const pane = within(await canvas.findByRole("region", { name: "Case 12" }));
    await expect(links(canvas)[0]).toHaveAttribute("aria-current", "page");
    for (const name of ["Follow", "Snooze", "Done"])
      await expect(await pane.findByRole("button", { name })).toBeVisible();
    // Follow is a button named by its act, with no pressed state (sweep web f-10).
    await expect(pane.getByRole("button", { name: "Follow" })).not.toHaveAttribute("aria-pressed");
    const [outlined, other] = await pane.findAllByRole("article", {
      name: "Comment by Rowan Reviewer",
    });
    // Marked current, so a screen reader hears which comment the row is about.
    await waitFor(() => expect(outlined).toHaveAttribute("aria-current", "true"));
    await expect(other).toHaveAttribute("aria-current", "false");
  },
};

/**
 * A reader who sees several Projects reads each case's number led by its Project's key, muted, with
 * the Project's name as its tooltip, as Linear leads an issue's number with its team's key; a
 * screen reader hears the number and the Project's name. The pane's crumb says the same.
 */
export const SeveralProjects: Story = {
  name: "Several projects",
  args: {
    rows: [
      mention,
      row({
        id: "case:0190a000-0000-7000-8000-000000000004",
        case: {
          ...(mention.case as NonNullable<InboxRow["case"]>),
          id: "0190a000-0000-7000-8000-000000000004",
          project_id: grants.id,
          title: "Site visit for the youth works subaward",
        },
      }),
    ],
    search: { group: mention.id },
  },
  parameters: {
    url: `/?group=${encodeURIComponent(mention.id)}`,
    queries: [projectsQuery(grants), ...caseQueries(), [keys.inboxCount(), 2], ...openCase()],
  },
  play: async ({ canvas }) => {
    const [here, there] = links(canvas) as [HTMLElement, HTMLElement];
    await expect(within(here).getByTitle("Purchasing")).toHaveTextContent("PUR");
    await expect(within(there).getByTitle("Sentinel grants")).toHaveTextContent("SG");
    await expect(here).toHaveAccessibleName(/^Unread\s*Case 12\s*in Purchasing/);
    await expect(there).toHaveAccessibleName(/^Unread\s*Case 12\s*in Sentinel grants/);
    const pane = within(await canvas.findByRole("region", { name: "Case 12 in Purchasing" }));
    await expect(pane.getByRole("link", { name: "Case 12 in Purchasing" })).toHaveTextContent(
      "PUR",
    );
  },
};

/**
 * While the unread count is still being read, the pane says nothing of it, never "No unread
 * notices" beside unread rows (clarity critique, requester).
 */
export const CountWhileRead: Story = {
  name: "Count while read",
  parameters: {
    queries: [projectsQuery(), ...caseQueries(), [workCount().queryKey, 18], ...openCase()],
  },
  beforeEach: () => mockApi([previews, [/GET .*\/inbox\/count/, never]]),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Select a notice")).toBeVisible();
    await expect(canvas.queryByText("No unread notices")).toBeNull();
  },
};

/** Nothing in the inbox at all. */
export const NoNotices: Story = {
  name: "No notices",
  args: { rows: [] },
  parameters: { queries: [projectsQuery(), ...caseQueries(), [keys.inboxCount(), 0]] },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "No notices" })).toBeVisible();
    await expect(canvas.getByText("No unread notices")).toBeVisible();
    // A new member is told what arrives here and given a way on (CMP-5).
    await expect(
      canvas.getByText(
        "When someone asks you to decide, mentions you, replies, or returns a case to you, it arrives here.",
      ),
    ).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Purchasing cases" })).toHaveAttribute(
      "href",
      "/projects/purchasing/cases",
    );
  },
};

const approval = { id: "approval", name: "Approval" };
const returnedAsk = row({
  id: `case:${CASE_ID}`,
  main: notice({
    kind: "assigned",
    reason: "Approval was assigned to you.",
    requirement: approval,
    id: "0190a000-0000-7000-8000-0000000f0021",
  }),
});
const decidedAsk = row({
  id: `case:${OTHER}`,
  case: { ...(mention.case as NonNullable<InboxRow["case"]>), id: OTHER, number: 13 },
  main: notice({
    kind: "reminder",
    reason: "Reminder: Approval was waiting on you.",
    requirement: approval,
    id: "0190a000-0000-7000-8000-0000000f0022",
  }),
});
const owedAsk = row({
  id: "case:0190a000-0000-7000-8000-000000000003",
  case: {
    ...(mention.case as NonNullable<InboxRow["case"]>),
    id: "0190a000-0000-7000-8000-000000000003",
    number: 14,
  },
  main: notice({
    kind: "assigned",
    reason: "Approval was assigned to you.",
    requirement: approval,
    id: "0190a000-0000-7000-8000-0000000f0023",
  }),
});

/**
 * Each asking row names the event, past tense, and where the ask stands now when that differs
 * (wave 7, IW-1): waiting for a resubmission, no longer waiting on the reader; nothing more while
 * it still waits on them.
 */
export const WhereAnAskStands: Story = {
  name: "Where an ask stands",
  args: { rows: [returnedAsk, decidedAsk, owedAsk] },
  decorators: [
    (Story) => (
      <StandingsContext
        value={{
          [returnedAsk.main.id]: {
            state: "waiting",
            sentence: "Waiting for Quote to be resubmitted.",
          },
          [decidedAsk.main.id]: { state: "done", sentence: "No longer waiting on you." },
          [owedAsk.main.id]: { state: "waiting_on_you", sentence: null },
        }}
      >
        <Story />
      </StandingsContext>
    ),
  ],
  play: async ({ canvas }) => {
    const [returned, done, owed] = links(canvas) as HTMLElement[];
    await expect(returned).toHaveTextContent(
      "Approval was assigned to you. · Now: Waiting for Quote to be resubmitted.",
    );
    await expect(done).toHaveTextContent(
      "Reminder: Approval was waiting on you. · Now: No longer waiting on you.",
    );
    await expect(owed).toHaveTextContent("Approval was assigned to you.");
    await expect(owed).not.toHaveTextContent("Now:");
  },
};

/** Unread only, with nothing unread: a way to show them all. */
export const NoUnread: Story = {
  name: "No unread notices",
  args: { rows: [], search: { unread: true } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "No unread notices" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Show all" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Show unread only" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  },
};

/** A filter that keeps nothing: a way to clear it. */
export const NoMatching: Story = {
  name: "No matching notices",
  args: { rows: [], search: { kind: "overdue" } },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "No matching notices" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Clear filters" })).toBeVisible();
  },
};

/** Three automatic reminders on three cases, folded into one row (wave 7, IW-2). */
const REMINDERS = `reminders:${people.ada.id}`;
const remindedOf = (n: number, id: string) => {
  const a = assignmentRow(n, {
    due_at: n === 4 ? "2026-04-01T04:00:00.000Z" : null,
    due_on: n === 4 ? "2026-03-31" : null,
    overdue: n === 4,
    due_sentence: n === 4 ? "Sentinel it was due on 31 March 2026." : null,
  });
  return {
    notice: notice({
      id,
      kind: "reminder",
      actor: null,
      reason: `Reminder: Sentinel approval ${n} was waiting on you.`,
      requirement: { id: "approval", name: `Sentinel approval ${n}` },
      assignment_id: a.id,
    }),
    assignment: a,
  };
};
const reminded = [
  remindedOf(4, "0190a000-0000-7000-8000-0000000f0031"),
  remindedOf(5, "0190a000-0000-7000-8000-0000000f0032"),
  remindedOf(6, "0190a000-0000-7000-8000-0000000f0033"),
];
const remindersRow = row({
  id: REMINDERS,
  case: null,
  main: reminded[0]?.notice as InboxNotice,
  others: reminded.slice(1).map((r) => r.notice),
  moved_to_inbox_at: "2026-09-27T09:00:00.000Z",
});
const remindedStandings = {
  [reminded[0]?.notice.id as string]: { state: "waiting_on_you" as const, sentence: null },
  [reminded[1]?.notice.id as string]: { state: "waiting_on_you" as const, sentence: null },
  [reminded[2]?.notice.id as string]: {
    state: "done" as const,
    sentence: "No longer waiting on you.",
  },
};

/**
 * The reader's automatic reminders are one row, "Reminders", saying how many and how many still
 * wait on them; chosen, its pane lists each ask as My work does, with its deadline and where it
 * stands, each a link to its row in My work, and Done and Snooze act on them all (IW-2).
 */
export const RemindersFolded: Story = {
  name: "Reminders folded into one row",
  args: { rows: [remindersRow, mention], search: { group: REMINDERS } },
  parameters: {
    url: `/?group=${encodeURIComponent(REMINDERS)}`,
    queries: [
      projectsQuery(),
      ...caseQueries(),
      [keys.inboxCount(), 2],
      [
        keys.lists("inbox-reminders"),
        {
          items: reminded.map((r) => ({
            notice_id: r.notice.id,
            created_at: r.notice.created_at,
            assignment: r.assignment,
            standing: remindedStandings[r.notice.id],
          })),
        },
      ],
    ],
  },
  decorators: [
    (Story) => (
      <StandingsContext value={remindedStandings}>
        <Story />
      </StandingsContext>
    ),
  ],
  play: async ({ canvas }) => {
    const [folded] = links(canvas) as HTMLElement[];
    await expect(folded).toHaveTextContent("Reminders");
    await expect(folded).toHaveTextContent("3 reminders · Now: 2 still wait on you");
    const pane = within(await canvas.findByRole("region", { name: "Reminders" }));
    await expect(pane.getByText("3 reminders. 2 still wait on you.")).toBeVisible();
    await expect(pane.getByRole("link", { name: "Open My work" })).toHaveAttribute("href", "/work");
    const asks = within(pane.getByRole("list", { name: "What the reminders are about" }));
    const [first, , third] = asks.getAllByRole("link") as HTMLElement[];
    await expect(first).toHaveTextContent("Sentinel case title 4");
    await expect(first).toHaveTextContent("Still waiting on you.");
    await expect(first).toHaveTextContent("· 31 Mar");
    await expect(first).toHaveAttribute(
      "href",
      `/work?case=${reminded[0]?.assignment.case_id}&requirement=approval`,
    );
    await expect(third).toHaveTextContent("No longer waiting on you.");
    for (const name of ["Snooze", "Done"])
      await expect(pane.getByRole("button", { name })).toBeVisible();
  },
};

const EXPORT_ID = "0190a000-0000-7000-8000-0000000e0001";
const exportReady = row({
  id: `notice:${EXPORT_ID}`,
  case: null,
  main: notice({
    kind: "export_ready",
    actor: null,
    reason: "Your export of Overdue (12,340 cases) is ready.",
    export: { id: EXPORT_ID, kind: "case_list" },
  }),
  moved_to_inbox_at: "2026-10-27T12:05:00.000Z",
});
const readyExport = {
  id: EXPORT_ID,
  kind: "case_list",
  filters: {},
  status: "ready",
  failure_reason: null,
  as_of: "2026-10-27T12:00:00.000Z",
  counts: { cases: 12340 },
  left_out: [],
  size_bytes: 1024,
  sha256: "a".repeat(64),
  ready_at: "2026-10-27T12:05:00.000Z",
  expires_at: "2026-11-03T12:05:00.000Z",
  requested_by_actor_id: "0190a000-0000-7000-8000-000000000001",
  created_at: "2026-10-27T12:00:00.000Z",
  filename: "purchasing-overdue-2026-10-27.csv",
};

/**
 * A list's export ready (wave 7, RL-1): its row says so and downloads from the row itself, beside
 * the row's own link, with nothing nested in it; the link is asked for at the press.
 */
let downloads: string[] = [];
export const ExportReady: Story = {
  name: "Export ready",
  beforeEach: () => {
    downloads = [];
    return mockApi([
      [
        /POST .*\/exports\/[^/]+\/download$/,
        (request) => {
          downloads.push(new URL(request.url).pathname.split("/").at(-2) ?? "");
          return json(200, {
            download_url: "/sentinel.csv",
            download_url_expires_at: "2026-11-03T12:05:00.000Z",
          });
        },
      ],
    ]);
  },
  args: { rows: [exportReady] },
  parameters: {
    queries: [
      projectsQuery(),
      ...caseQueries(),
      [keys.inboxCount(), 1],
      [exportRow(EXPORT_ID).queryKey, readyExport],
    ],
  },
  play: async ({ canvas }) => {
    const [link] = links(canvas) as HTMLElement[];
    await expect(link).toHaveTextContent("Your export of Overdue (12,340 cases) is ready.");
    await expect(within(link as HTMLElement).queryAllByRole("button")).toHaveLength(0);
    const download = canvas.getByRole("button", {
      name: "Download purchasing-overdue-2026-10-27.csv",
    });
    await expect(download).toBeVisible();
    // Nothing lies over it: the point at its centre is the button itself.
    const box = download.getBoundingClientRect();
    await expect(
      download.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)),
    ).toBe(true);
    await userEvent.click(download);
    await waitFor(() => expect(downloads).toEqual([EXPORT_ID]));
  },
};

/** Past its 7 days the row says the file was removed, with no Download. */
export const ExportExpired: Story = {
  name: "Export expired",
  args: { rows: [exportReady] },
  parameters: {
    queries: [
      projectsQuery(),
      ...caseQueries(),
      [keys.inboxCount(), 1],
      [exportRow(EXPORT_ID).queryKey, { ...readyExport, status: "expired" }],
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("button", { name: /^Download/ })).toBeNull();
    await expect(canvas.getByText(/This export expired/)).toBeVisible();
  },
};

/** At 390 px the row's Download is still above its link, at touch size. */
export const ExportReadyPhone: Story = {
  ...ExportReady,
  name: "Export ready, phone",
  globals: { viewport: { value: "phone" } },
};
