import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { commentList, history, packageList } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  comment,
  decision,
  generator,
  historyEntry,
  mockApi,
  offline,
  PROJECT_ID,
  people,
  storyCase,
} from "@/testing/stories";
import { HistoryList } from "./history-list";

const approved = decision({ rationale: "Sentinel within the quarter's budget." });
const listKey = history.infiniteListOptions({
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  limit: 25,
}).queryKey;

const commentsKey = commentList({ case_id: CASE_ID }).queryKey;
/** No audit package yet, as the foot of the history reads it. */
const noPackages = [packageList(PROJECT_ID, CASE_ID).queryKey, { items: [], next_cursor: null }];
/** A comment between the two entries of the first page, and one after the entry the next page reads. */
const comments = {
  items: [
    comment(1, { created_at: "2026-09-26T10:00:00.000Z", body: "Sentinel between the entries." }),
    comment(2, { created_at: "2026-09-27T09:00:00.000Z", body: "Sentinel after the close." }),
  ],
  next_cursor: null,
};

const meta = {
  title: "Case/History",
  component: HistoryList,
  parameters: {
    queries: [
      ...caseQueries(),
      [commentsKey, comments],
      noPackages,
      [
        listKey,
        {
          pages: [
            {
              items: [
                historyEntry({
                  id: "0190a000-0000-7000-8000-000000000f01",
                  sequence: 1,
                  command: "start_case",
                  sentence: "Sentinel Riley Requester started this case.",
                  occurred_at: "2026-09-26T09:00:00.000Z",
                  evidence_ids: ["0190a000-0000-7000-8000-0000000e0001"],
                  policy_version_ids: ["0190a000-0000-7000-8000-0000000b0001"],
                }),
                historyEntry({
                  decision_id: approved.id,
                  identification: {
                    method: "signed_in",
                    provider: "https://sign-in.example.test/realms/acme",
                  },
                }),
              ],
              next_cursor: "cursor-2",
            },
          ],
          pageParams: [undefined],
        },
      ],
    ],
  },
  args: { detail: storyCase({ decisions: [approved] }) },
  beforeEach: () =>
    mockApi([
      [
        /GET .*\/history\?.*cursor=cursor-2/,
        () =>
          json(200, {
            items: [
              historyEntry({
                id: "0190a000-0000-7000-8000-000000000f03",
                sequence: 3,
                command: "close_case",
                sentence: "Sentinel Ada Approver closed this case.",
                reason: "Sentinel the order was cancelled.",
                occurred_at: "2026-09-26T18:00:00.000Z",
              }),
            ],
            next_cursor: null,
          }),
      ],
    ]),
} satisfies Meta<typeof HistoryList>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A reader in New York reads each row's time in their own zone: 14:05 in UTC is 10:05 there,
 * named on hover (CMP-3).
 */
export const InTheReadersZone: Story = {
  parameters: { timeZone: "America/New_York" },
  play: async ({ canvas }) => {
    const times = await canvas.findAllByText("26 September 2026", {
      exact: false,
      selector: "time",
    });
    await expect(times.map((t) => t.textContent)).toContain("26 September 2026, 10:05 EDT");
  },
};

/** Each entry's sentence, its instant, and its reason; ids behind the row's menu; "Show more" reads on. */
export const Entries: Story = {
  play: async ({ canvas, userEvent }) => {
    for (const text of [
      "Sentinel Riley Requester started this case.",
      "Sentinel Rowan Reviewer chose Approve on Budget review.",
      "Sentinel within the quarter's budget.",
    ]) {
      await expect(await canvas.findByText(text, { exact: true })).toBeVisible();
    }
    // Each row's time as Linear's feed says it, the exact instant on hover and in its datetime.
    const times = canvas.getAllByText("26 September 2026", { exact: false, selector: "time" });
    const when = times.find((t) => t.textContent === "26 September 2026, 14:05 UTC");
    await expect(when).toHaveAttribute("datetime", expect.stringContaining("2026-09-26T14:05"));
    await expect(canvas.queryByText("81234")).toBeNull();
    // No line of identifiers under each row: they are one press away, in the row's menu.
    await expect(canvas.queryByRole("button", { name: "Identifiers" })).toBeNull();
    const showIdentifiers = async (n: number) => {
      const menus = canvas.getAllByRole("button", { name: "Actions for this entry" });
      await userEvent.click(menus[n] as HTMLElement);
      await userEvent.click(await screen.findByRole("menuitem", { name: "Show identifiers" }));
    };
    await showIdentifiers(0);
    await expect(await canvas.findByText("0190a000-0000-7000-8000-000000000f01")).toBeVisible();
    await expect(canvas.getByText("0190a000-0000-7000-8000-0000000e0001")).toBeVisible();
    await expect(canvas.getByText("0190a000-0000-7000-8000-0000000b0001")).toBeVisible();
    // A decision's entry says how its person was identified, in words.
    await showIdentifiers(1);
    await expect(
      await canvas.findByText("Signed in through sign-in.example.test/realms/acme"),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await expect(await canvas.findByText("Sentinel the order was cancelled.")).toBeVisible();
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Show more" })).toBeNull());
  },
};

/**
 * Comments in the entries' story: one between the first page's entries, and one after the close,
 * which waits until Show more has read the history to its end.
 */
export const WithComments: Story = {
  name: "With comments",
  play: async ({ canvas, canvasElement, userEvent }) => {
    const between = await canvas.findByText("Sentinel between the entries.");
    const rows = [...canvasElement.querySelectorAll("ol > li")].map((li) => li.textContent ?? "");
    await expect(rows.findIndex((t) => t.includes("Sentinel between the entries."))).toBe(1);
    await expect(between).toBeVisible();
    await expect(canvas.queryByText("Sentinel after the close.")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await expect(await canvas.findByText("Sentinel after the close.")).toBeVisible();
    const after = [...canvasElement.querySelectorAll("ol > li")].map((li) => li.textContent ?? "");
    await expect(after.at(-1)).toContain("Sentinel after the close.");
  },
};

/**
 * A thread resolved, then reopened, each told in its place in time with who did it (final review
 * CMP-6), as GitHub's timeline says a conversation was resolved; Show thread opens the thread and
 * puts focus on its first comment.
 */
export const ThreadResolved: Story = {
  name: "Thread resolved and reopened",
  parameters: {
    queries: [
      ...caseQueries(),
      [commentsKey, comments],
      noPackages,
      [
        listKey,
        {
          pages: [
            {
              items: [
                historyEntry({
                  id: "0190a000-0000-7000-8000-000000000f01",
                  sequence: 1,
                  command: "start_case",
                  sentence: "Sentinel Riley Requester started this case.",
                  occurred_at: "2026-09-26T09:00:00.000Z",
                }),
                historyEntry({
                  id: "0190a000-0000-7000-8000-000000000f02",
                  sequence: 2,
                  sentence: "Sentinel the second entry.",
                  occurred_at: "2026-09-26T14:05:00.000Z",
                }),
              ],
              next_cursor: null,
            },
          ],
          pageParams: [undefined],
        },
      ],
    ],
  },
  beforeEach: () =>
    mockApi([
      [
        /GET .*\/comment-resolutions/,
        () =>
          json(200, {
            items: [
              {
                id: "0190a000-0000-7000-8000-0000000c0r01",
                comment_id: comments.items[0]?.id,
                resolved: true,
                actor_id: people.ada.id,
                created_at: "2026-09-26T11:00:00.000Z",
              },
              {
                id: "0190a000-0000-7000-8000-0000000c0r02",
                comment_id: comments.items[0]?.id,
                resolved: false,
                actor_id: people.rowan.id,
                created_at: "2026-09-27T10:00:00.000Z",
              },
            ],
            next_cursor: null,
          }),
      ],
    ]),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await canvas.findByText(/Ada Approver resolved a thread/);
    const rows = () =>
      [...canvasElement.querySelectorAll("ol > li")].map((li) => li.textContent ?? "");
    // After the comment it is about and before the next entry; the reopen after the comment later.
    await expect(rows().findIndex((t) => t.includes("resolved a thread"))).toBe(2);
    await expect(rows().findIndex((t) => t.includes("Rowan Reviewer reopened a thread"))).toBe(
      rows().length - 1,
    );
    await userEvent.click(canvas.getAllByRole("button", { name: "Show thread" })[0] as HTMLElement);
    await waitFor(() =>
      expect(document.activeElement?.id).toBe(`comment-${comments.items[0]?.id}`),
    );
  },
};

/**
 * Offline with the history read but its comments never read, the audit package's section still
 * shows at the foot, saying generating one needs a connection: the comments' read is paused, which
 * settles it as a refusal would.
 */
export const OfflineWithoutComments: Story = {
  name: "Offline, comments never read",
  parameters: {
    // A reader who may generate one, so the section shows with no package yet.
    queries: [
      ...meta.parameters.queries.filter(([key]) => key !== commentsKey),
      [keys.session(), generator()],
    ],
  },
  beforeEach: () => offline(),
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("You are offline. Generating a package needs a connection."),
    ).toBeVisible();
  },
};

/** While the first page is read, the list is drawn as rows. */
export const Loading: Story = {
  parameters: { queries: caseQueries() },
  beforeEach: () => mockApi([[/GET .*\/history\?/, () => new Promise<Response>(() => {})]]),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Loading the history")).toBeInTheDocument();
  },
};

/** A history the reader cannot read says so in place of the list. */
export const Unreadable: Story = {
  parameters: { queries: caseQueries() },
  beforeEach: () =>
    mockApi([
      [
        /GET .*\/history\?/,
        () => json(403, failure("forbidden", "Sentinel you cannot read this history.")),
      ],
    ]),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel you cannot read this history.",
    );
    await expect(canvas.queryByText("Loading the history")).toBeNull();
  },
};

/** A later page that fails says so under the list, and Show more stays to ask again. */
export const ShowMoreFails: Story = {
  name: "Show more fails",
  beforeEach: () =>
    mockApi([
      [
        /GET .*\/history\?.*cursor=cursor-2/,
        () => json(500, failure("internal", "Sentinel the history could not be read.")),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "Sentinel the history could not be read.",
    );
    await expect(canvas.getByRole("button", { name: "Show more" })).toBeVisible();
  },
};

/** One of Riley's entries in a few minutes, a file added unless told otherwise. */
const run = (n: number, fields: Parameters<typeof historyEntry>[0]) =>
  historyEntry({
    id: `0190a000-0000-7000-8000-000000000f1${n}`,
    sequence: 10 + n,
    command: "add_evidence",
    decision_id: null,
    actor_id: people.riley.id,
    occurred_at: `2026-09-26T09:0${n}:00.000Z`,
    ...fields,
  });

/**
 * A long history reads as the case's activity, as Linear's coalesces one person's changes: a run
 * of one person's minor entries close together is its first, with "2 more" opening the rest, each
 * whole; an act of weight, a waiver with its reason, stands on its own even amid the run, its reason
 * shown once under its sentence; a decision stands on its own.
 */
export const LongHistory: Story = {
  name: "Long history",
  parameters: {
    queries: [
      ...caseQueries(),
      [commentsKey, { items: [], next_cursor: null }],
      noPackages,
      [
        listKey,
        {
          pages: [
            {
              items: [
                run(1, {
                  command: "start_case",
                  sentence: "Sentinel Riley Requester started the case.",
                }),
                run(2, {
                  sentence: "Sentinel Riley Requester added the quote to Quote.",
                }),
                run(3, {
                  sentence: "Sentinel Riley Requester added the justification to Quote.",
                }),
                run(4, {
                  sentence: "Sentinel Riley Requester added the budget memo to Budget review.",
                }),
                run(5, {
                  command: "waive_requirement",
                  requirement_id: "legal",
                  requirement_name: "Legal review",
                  reason: "Sentinel covered by the master agreement.",
                  requirement_statuses_before: { legal: "open" },
                  requirement_statuses_after: { legal: "waived" },
                  sentence:
                    "Sentinel Riley Requester waived Legal review: Sentinel covered by the master agreement.",
                }),
                historyEntry({
                  id: "0190a000-0000-7000-8000-000000000f20",
                  sequence: 20,
                  decision_id: approved.id,
                  actor_id: people.riley.id,
                  occurred_at: "2026-09-26T09:06:00.000Z",
                  sentence: "Sentinel Riley Requester chose Submit on Quote.",
                }),
              ],
              next_cursor: null,
            },
          ],
          pageParams: [undefined],
        },
      ],
    ],
  },
  play: async ({ canvas, userEvent }) => {
    await expect(
      await canvas.findByText("Sentinel Riley Requester started the case."),
    ).toBeVisible();
    await expect(
      canvas.getByText("Sentinel Riley Requester added the quote to Quote."),
    ).toBeVisible();
    await expect(canvas.queryByText(/added the budget memo/)).toBeNull();
    // The waiver is seen without a press, its reason once under it.
    await expect(canvas.getByText("Sentinel Riley Requester waived Legal review.")).toBeVisible();
    await expect(canvas.getAllByText(/Sentinel covered by the master agreement/)).toHaveLength(1);
    await userEvent.click(canvas.getByRole("button", { name: "2 more" }));
    const rest = canvas.getByRole("list", { name: "The rest of the run" });
    await expect(
      within(rest).getByText("Sentinel Riley Requester added the budget memo to Budget review."),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel Riley Requester chose Submit on Quote.")).toBeVisible();
  },
};
