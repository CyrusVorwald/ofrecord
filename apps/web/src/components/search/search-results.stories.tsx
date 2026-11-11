import type { CaseListItem } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { ApiError } from "@/lib/api";
import type { Project } from "@/lib/tables";
import { caseRow, openRequirement, PROJECT_ID, settled, wide } from "@/testing/stories";
import { matchCount, SearchPageField, SearchResults, searchState } from "./search-results";

const project = (id: string, name: string, slug: string): Project => ({
  id,
  name,
  slug,
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
});
const purchasing = project(PROJECT_ID, "Purchasing", "purchasing");
const finance = project("0190a000-0000-7000-8000-0000000000f2", "Finance office", "finance-office");

/** A case waiting on a long pool and a dated deadline, as the search page's broken rows were. */
const waiting = caseRow(6, {
  title: "Mosaic Learning",
  summary: {
    active_stages: [{ id: "decision", name: "Decision" }],
    open_requirements: [
      openRequirement({
        id: "approval",
        name: "Approval",
        due_text: "Due 21 October 2026",
        waiting_on: "waiting on you or anyone else with the Approver role",
        waiting_on_short: "You or the Approver role",
        waiting_on_you: true,
      }),
    ],
    overdue: false,
    following: false,
    may_remind: false,
  },
});
const found = [
  caseRow(2, { project_id: finance.id, title: "Larkspur Learning" }),
  waiting,
  caseRow(9, { title: "Learning Tree Supplies", final_state: "approved" }),
];

/** The search page as the route lays it out: the field and the count, then the cases found. */
function Page({
  q,
  total = found.length,
  items = found,
  error = null,
  records,
}: {
  q: string;
  total?: number;
  items?: CaseListItem[];
  error?: unknown;
  records?: number;
}) {
  const [shown, setShown] = useState(q);
  return (
    <div className="flex min-h-svh flex-col">
      <div className="flex items-center gap-3 border-b px-4 py-2">
        <SearchPageField q={shown} onSearch={setShown} />
        <p role="status" className="text-xs text-muted-foreground">
          {shown && !error ? matchCount(total) : ""}
        </p>
      </div>
      <SearchResults
        q={shown}
        projects={[purchasing, finance]}
        items={items}
        total={total}
        error={error}
        records={records}
      />
    </div>
  );
}

const meta = {
  title: "Search/Results",
  component: Page,
  parameters: { layout: "fullscreen" },
  args: { q: "Learning" },
} satisfies Meta<typeof Page>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * At 1440 px each case is the case list's row, one line: the Project whose best match ranks first
 * leads, and whom it waits on, in the engine's short form, and its deadline hold one line.
 */
export const Results: Story = {
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("3 cases match");
    const lists = canvas.getAllByRole("list");
    await expect(lists.map((l) => l.getAttribute("aria-label"))).toEqual([
      "Finance office",
      "Purchasing",
    ]);
    const row = within(lists[1] as HTMLElement).getAllByRole("link")[0] as HTMLElement;
    await expect(row).toHaveTextContent("Mosaic Learning");
    await expect(row).toHaveAttribute("href", `/projects/purchasing/cases/${waiting.id}`);
    await expect(within(row).getByText("You or the Approver role")).toBeVisible();
    // One line of the case list's height, 44 px (VS-1), the deadline beside whom it waits on.
    await expect(row.getBoundingClientRect().height).toBe(44);
  },
};

/** On a phone each row takes the case list's two lines. */
export const ResultsOnAPhone: Story = {
  name: "Results, phone",
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    for (const link of canvas.getAllByRole("link")) {
      await expect(link.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    }
  },
};

/** More match than are shown: the page says so, and how to narrow it. */
export const OverTheLimit: Story = {
  name: "Over the limit",
  args: { total: 64 },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent("64 cases match");
    await expect(
      canvas.getByText("The best 3 of 64 are shown. Add words to narrow the search."),
    ).toBeVisible();
  },
};

/** Nothing found says so for what was typed. */
export const NoMatch: Story = {
  name: "No match",
  args: { q: "zzz", items: [], total: 0 },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "No cases match zzz" })).toBeVisible();
  },
};

/**
 * No case matches but records do: the page says how many and offers them, so a record the palette
 * found is never "No cases match" alone (records-lists RL-10).
 */
export const OnlyRecordsMatch: Story = {
  name: "Only records match",
  args: { q: "juniper", items: [], total: 0, records: 1 },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "No cases match juniper" })).toBeVisible();
    await expect(canvas.getByText("1 record matches.")).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Show the record" })).toHaveAttribute(
      "href",
      "/search?q=juniper&type=records",
    );
  },
};

/** With nothing typed, the page says what it searches, with focus in the field. */
export const Empty: Story = {
  args: { q: "" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Search cases and records" })).toBeVisible();
    await expect(canvas.getByRole("searchbox", { name: "Search cases and records" })).toHaveFocus();
  },
};

/** A search that failed says why. */
export const Failed: Story = {
  args: {
    error: new ApiError(403, {
      error: { code: "not_permitted", message: "Sentinel you cannot search.", request_id: null },
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Sentinel you cannot search.");
  },
};

/**
 * The field sends what is typed a moment after the last key, and follows a search the address
 * changes from elsewhere without sending it back.
 */
export const Field: StoryObj<typeof SearchPageField> = {
  render: (args) => <SearchPageField {...args} />,
  args: { q: "foo", onSearch: fn() },
  play: async ({ args, canvas, userEvent, step }) => {
    const field = canvas.getByRole("searchbox", { name: "Search cases and records" });
    await step("typed", async () => {
      await userEvent.clear(field);
      await userEvent.type(field, "bar");
      await waitFor(() => expect(args.onSearch).toHaveBeenLastCalledWith("bar"));
    });
  },
};

/** The address moves to another search: the field shows it, and sends nothing back. */
export const FieldFollowsTheAddress: StoryObj<typeof SearchPageField> = {
  name: "Field follows the address",
  render: function Render(args) {
    const [q, setQ] = useState("foo");
    return (
      <>
        <SearchPageField {...args} q={q} />
        <button type="button" onClick={() => setQ("bar")}>
          Elsewhere
        </button>
      </>
    );
  },
  args: { q: "foo", onSearch: fn() },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Elsewhere" }));
    const field = canvas.getByRole("searchbox", { name: "Search cases and records" });
    await expect(field).toHaveValue("bar");
    await settled();
    await expect(args.onSearch).not.toHaveBeenCalled();
  },
};

/** A search still being read says what it reads, across the top of the page (quality sweep f-26). */
export const LoadingNamesTheSearch: Story = {
  render: () => <div>{searchState("Learning", null, undefined)}</div>,
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("progressbar", { name: "Loading the search results" }),
    ).toBeInTheDocument();
  },
};

/**
 * The page's field is the lists' own: Escape empties it and the page says what it searches again,
 * and "/" reaches it from the page (quality sweep f-37).
 */
export const EscapeClearsTheSearch: Story = {
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole("searchbox", { name: "Search cases and records" });
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await expect(field).toHaveValue("");
    await expect(
      await canvas.findByRole("heading", { name: "Search cases and records" }),
    ).toBeVisible();
    field.blur();
    await userEvent.keyboard("/");
    await waitFor(() => expect(field).toHaveFocus());
  },
};

/** On a phone the field leads its row, the count after it, as on a wide screen (review N3). */
export const FieldLeadsOnAPhone: Story = {
  name: "Field leads, phone",
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    const field = canvas.getByRole("searchbox", { name: "Search cases and records" });
    const count = canvas.getByRole("status");
    await expect(count).toHaveTextContent("3 cases match");
    await expect(count.getBoundingClientRect().left).toBeGreaterThan(
      field.getBoundingClientRect().left,
    );
  },
};
