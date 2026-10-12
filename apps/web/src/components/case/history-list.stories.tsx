import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { commentList, history } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  comment,
  decision,
  historyEntry,
  mockApi,
  PROJECT_ID,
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

/** Each entry's sentence, its instant, and its reason; ids fold away; "Show more" reads on. */
export const Entries: Story = {
  play: async ({ canvas, userEvent }) => {
    for (const text of [
      "Sentinel Riley Requester started this case.",
      "Sentinel Rowan Reviewer chose Approve on Budget review.",
      "Sentinel within the quarter's budget.",
      "26 September 2026, 14:05 UTC",
    ]) {
      await expect(await canvas.findByText(text, { exact: true })).toBeVisible();
    }
    await expect(canvas.queryByText("81234")).toBeNull();
    const [identifiers] = canvas.getAllByRole("button", { name: "Identifiers" });
    await userEvent.click(identifiers as HTMLElement);
    await expect(await canvas.findByText("0190a000-0000-7000-8000-000000000f01")).toBeVisible();
    await expect(canvas.getByText("0190a000-0000-7000-8000-0000000e0001")).toBeVisible();
    await expect(canvas.getByText("0190a000-0000-7000-8000-0000000b0001")).toBeVisible();
    // A decision's entry says how its person was identified, in words.
    const [, decided] = canvas.getAllByRole("button", { name: "Identifiers" });
    await userEvent.click(decided as HTMLElement);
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
