import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRouterState } from "@tanstack/react-router";
import { expect, fn, screen, spyOn, waitFor, within } from "storybook/test";
import { ApiError } from "@/lib/api";
import { listDefaults } from "@/lib/case-list";
import { expectRows } from "@/testing/rows";
import { caseQueries, caseRow, GRANT_ID, openRequirement, phone, wide } from "@/testing/stories";
import { CaseList } from "./case-list";

const budget = openRequirement({
  id: "budget",
  name: "Sentinel budget review",
  due_at: "2026-10-03T09:00:00.000Z",
  due_text: "Sentinel due 3 October",
  due_short: "Sentinel 3 Oct",
});
const approval = openRequirement({ id: "approval", name: "Sentinel approval" });
const legal = openRequirement({ id: "legal", name: "Sentinel legal review" });
const review = [{ id: "review", name: "Sentinel review stage" }];
const places = {
  groupTotals: null,
  subGroupTotals: null,
  groupKeys: {},
  subGroupKeys: {},
  placements: null,
  columnValues: {},
};
const summary = (open_requirements = [budget], overdue = false) => ({
  active_stages: review,
  open_requirements,
  overdue,
  following: false,
  may_remind: false,
});

const meta = {
  title: "Cases/Case list",
  component: CaseList,
  parameters: { layout: "fullscreen", queries: caseQueries() },
  args: {
    rows: [caseRow(14, { summary: summary() }), caseRow(13, { final_state: "approved" })],
    list: "story",
    pending: false,
    projectSlug: "purchasing",
    display: listDefaults,
    places,
  },
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof CaseList>;
export default meta;
type Story = StoryObj<typeof meta>;

const oneRow = (fields: Parameters<typeof caseRow>[1]) => ({ rows: [caseRow(1234, fields)] });
/** The one of an element's copies a screen shows: marks sit beside the title, or on a phone's second line. */
const shown = (elements: HTMLElement[]) => elements.filter((el) => el.checkVisibility());

/**
 * Principle 1 in a row: the stage, every open requirement with whom it waits on in the server's
 * words and its deadline, and how long since the case changed.
 */
export const EveryOpenRequirement: Story = {
  name: "Every open requirement",
  globals: wide,
  args: oneRow({ summary: summary([legal, budget, approval]) }),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    await expect(row).toHaveAttribute("href", `/projects/purchasing/cases/${caseRow(1234).id}`);
    for (const text of [
      "Case 1234",
      "Sentinel case title 1234",
      "Sentinel review stage",
      "Sentinel legal review",
      "Sentinel budget review",
      "Sentinel approval",
      "sentinel waiting on whoever Sentinel budget review asks",
      "Sentinel due 3 October",
    ]) {
      await expect(within(row).getByText(text)).toBeVisible();
    }
    await expect(
      within(row).getByText(/^Last changed 26 September 2026, \d{2}:\d{2} UTC$/),
    ).toBeVisible();
    await expect(within(row).queryByText("Sentinel purchase")).toBeNull();
    // Four digits fit the number's column.
    const number = within(row).getByText("Case 1234");
    await expect(number.scrollWidth).toBeLessThanOrEqual(number.clientWidth);
  },
};

/**
 * At 390 px the row is two lines, the first requirement on the second with how many more are open
 * and the short date, with no scrolling sideways (CL-X1).
 */
export const EveryOpenRequirementOnAPhone: Story = {
  name: "Every open requirement, phone",
  globals: phone,
  args: oneRow({ summary: summary([budget, legal, approval]) }),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel budget review")).toBeVisible();
    for (const name of ["Sentinel legal review", "Sentinel approval"])
      await expect(canvas.getByText(name)).not.toBeVisible();
    await expect(shown(canvas.getAllByText("+2"))).toHaveLength(1);
    const due = shown(canvas.getAllByText("Sentinel 3 Oct"))[0] as HTMLElement;
    await expect(due.scrollWidth).toBeLessThanOrEqual(due.clientWidth);
    await expect(canvas.getByRole("link")).toHaveAccessibleName(/and 2 more open steps/);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
    // Whom it waits on wraps rather than being cut (product principle 1).
    const who = shown(
      canvas.getAllByText("Sentinel Sentinel budget review role"),
    )[0] as HTMLElement;
    await expect(who.scrollWidth).toBeLessThanOrEqual(who.clientWidth);
  },
};

/**
 * From 768 px each open requirement keeps to one line, however long its name and whom it waits on:
 * the name ends in an ellipsis and the next requirement starts a line of its own (CL-5).
 */
export const OneLinePerRequirementWide: Story = {
  name: "One line per requirement, wide",
  globals: wide,
  args: oneRow({
    summary: summary([
      {
        ...budget,
        name: "Sentinel send the general ledger detail behind each drawdown since 1 May 2026",
        waiting_on: "sentinel waiting on anyone with the Finance director or Grants manager role",
        waiting_on_short: "Sentinel Finance director or Grants manager role",
      },
      legal,
      approval,
    ]),
  }),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    const lineHeight = Number.parseFloat(getComputedStyle(row).lineHeight);
    for (const name of [
      /^Sentinel send the general/,
      /^Sentinel legal review$/,
      /^Sentinel approval$/,
    ]) {
      const line = within(row).getByText(name).parentElement as HTMLElement;
      await expect(line.getBoundingClientRect().height).toBeLessThanOrEqual(lineHeight + 1);
    }
    // The full sentence stays the row's to a screen reader.
    await expect(row).toHaveAccessibleName(/sentinel waiting on anyone with the Finance director/);
  },
};

/**
 * On a phone a long role pair beside the overdue mark and "+2" wraps onto a second line rather than
 * ending in an ellipsis, so whom it waits on is never cut (product principle 1, CL-X1).
 */
export const LongRolePairOnAPhone: Story = {
  name: "Long role pair, phone",
  globals: phone,
  args: oneRow({
    summary: summary(
      [
        {
          ...budget,
          waiting_on: "sentinel waiting on anyone with the Finance director or Grants manager role",
          waiting_on_short: "Sentinel Finance director or Grants manager role",
          overdue: true,
        },
        legal,
        approval,
      ],
      true,
    ),
  }),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    const who = shown(
      within(row).getAllByText("Sentinel Finance director or Grants manager role"),
    )[0] as HTMLElement;
    await expect(who.scrollWidth).toBeLessThanOrEqual(who.clientWidth);
    for (const text of ["Overdue", "+2"]) {
      const box = (shown(within(row).getAllByText(text))[0] as HTMLElement).getBoundingClientRect();
      await expect([
        text,
        box.width > 0,
        box.right <= row.getBoundingClientRect().right + 1,
      ]).toEqual([text, true, true]);
    }
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/** A requirement no one can act on marks its case and says why, for the admin who can fix it (CL-1). */
export const NoOneCanAct: Story = {
  name: "No one can act",
  args: oneRow({
    summary: summary([
      {
        ...approval,
        waiting_on: "no one is currently able to act on this",
        waiting_on_short: "No one",
        no_one_able: true,
        no_one_able_reason: "Sentinel no one holds the Sentinel role.",
      },
    ]),
  }),
  play: async ({ canvas }) => {
    await expect(shown(canvas.getAllByText("No one can act"))).toHaveLength(1);
    await expect(shown(canvas.getAllByText("No one"))).toHaveLength(1);
    await expect(canvas.getByRole("link")).toHaveAccessibleName(
      /Sentinel no one holds the Sentinel role\./,
    );
  },
};

/** From 768 px the columns sit at one place down the list: number, title, stage, requirements, age. */
export const AlignedColumns: Story = {
  name: "Aligned columns",
  globals: wide,
  args: {
    rows: [
      caseRow(14, { summary: summary([legal]) }),
      caseRow(9, { title: "Sentinel short", summary: summary([approval]) }),
    ],
  },
  play: async ({ canvas }) => {
    const [first, second] = canvas.getAllByRole("link") as [HTMLElement, HTMLElement];
    const left = (row: HTMLElement, text: RegExp) =>
      within(row).getByText(text).getBoundingClientRect().left;
    for (const text of [/^Case \d+$/, /^Sentinel (case title|short)/, /^Sentinel review stage$/]) {
      await expect(left(first, text)).toBe(left(second, text));
    }
    await expect(left(first, /^Sentinel legal review$/)).toBe(left(second, /^Sentinel approval$/));
    const age = (row: HTMLElement) => row.querySelector("time")?.getBoundingClientRect().right;
    await expect(age(first)).toBe(age(second));
  },
};

/** At 1440 px a case with one open requirement is one line, 44 px tall (VS-1). */
export const DenseRowWide: Story = {
  name: "Dense row, wide",
  globals: wide,
  args: oneRow({ summary: summary([approval]) }),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link").getBoundingClientRect().height).toBe(44);
  },
};

/** A requirement the server says waits on the reader marks the row with the one accent. */
export const WaitingOnYou: Story = {
  name: "Waiting on you",
  args: oneRow({
    summary: summary([
      legal,
      { ...approval, waiting_on_you: true, waiting_on: "sentinel waiting on you or Sam Lee" },
    ]),
  }),
  play: async ({ canvas }) => {
    await expect(shown(canvas.getAllByText("Waiting on you"))).toHaveLength(1);
    // The short form shows; the engine's sentence is the row's to a screen reader.
    await expect(canvas.getByRole("link")).toHaveAccessibleName(
      /sentinel waiting on you or Sam Lee/,
    );
  },
};

/** Comments the reader has not read on a case they follow: one dot, in the row's gutter. */
export const UnreadComments: Story = {
  name: "Unread comments",
  args: oneRow({
    unread_comments: 2,
    last_comment_at: "2026-09-26T08:00:00.000Z",
    summary: summary([{ ...approval, waiting_on_you: true }]),
  }),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    await expect(row).toHaveAccessibleName(/^Unread comments Case 1234 /);
    await expect(within(row).getAllByRole("img", { name: "Unread comments" })).toHaveLength(1);
  },
};

/**
 * A passed deadline shows the warning mark with the day it was due, as Linear's date chip keeps
 * its date once past (IW-5); the tooltip and a screen reader say the engine's sentence.
 */
export const Overdue: Story = {
  args: oneRow({
    summary: summary([{ ...budget, due_at: "2026-09-24T09:00:00.000Z", overdue: true }], true),
  }),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Overdue")).toHaveLength(1);
    await expect(canvas.getByText("· Sentinel 3 Oct")).toBeVisible();
    await expect(canvas.queryByText("Sentinel due 3 October")).toBeNull();
  },
};

/** On a phone too the step's line says the day it was due, the deadline taking a line of its own where it must (IW-5). */
export const OverdueOnAPhone: Story = {
  name: "Overdue, phone",
  globals: phone,
  args: oneRow({
    summary: summary([{ ...budget, due_at: "2026-09-24T09:00:00.000Z", overdue: true }], true),
  }),
  play: async ({ canvas }) => await saysLateOnce(canvas),
};

/** Overdue said once on the row, with the day it was due (IW-5, K-1). */
async function saysLateOnce(canvas: { getAllByText: (text: string) => HTMLElement[] }) {
  await expect(shown(canvas.getAllByText("Overdue"))).toHaveLength(1);
  await expect(shown(canvas.getAllByText("· Sentinel 3 Oct"))).toHaveLength(1);
}

/**
 * On a phone only the first step's line shows, so a case whose second step is the late one carries
 * the mark itself, with that step's day (quality sweep K-1).
 */
export const SecondOverdueOnAPhone: Story = {
  name: "Second step overdue, phone",
  globals: phone,
  args: oneRow({
    summary: summary(
      [legal, { ...budget, due_at: "2026-09-24T09:00:00.000Z", overdue: true }],
      true,
    ),
  }),
  play: async ({ canvas }) => await saysLateOnce(canvas),
};

/** With the Due column hidden, no step line says Overdue, so the case's own mark does (K-1). */
export const OverdueDueHidden: Story = {
  name: "Overdue, Due hidden",
  globals: wide,
  args: {
    ...oneRow({
      summary: summary([{ ...budget, due_at: "2026-09-24T09:00:00.000Z", overdue: true }], true),
    }),
    display: {
      ...listDefaults,
      columns: listDefaults.columns.filter((c) => c !== "due"),
    },
  },
  play: async ({ canvas }) => await saysLateOnce(canvas),
};

/**
 * At 390 px a long first requirement ends in an ellipsis before its overdue mark, which keeps its
 * room on the second line.
 */
export const OverdueLongNameOnAPhone: Story = {
  name: "Overdue, long requirement name, phone",
  globals: phone,
  args: oneRow({
    summary: summary(
      [
        {
          ...budget,
          name: "Sentinel budget review by the finance office under the delegated authority schedule",
          waiting_on_short: "Sentinel Finance",
          due_at: "2026-09-24T09:00:00.000Z",
          overdue: true,
        },
        legal,
      ],
      true,
    ),
  }),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    const mark = shown(within(row).getAllByText("Overdue"))[0] as HTMLElement;
    const line = mark.closest(".overflow-hidden") as HTMLElement;
    const box = mark.getBoundingClientRect();
    await expect(box.width).toBeGreaterThan(0);
    await expect(box.right).toBeLessThanOrEqual(line.getBoundingClientRect().right + 1);
    await expect(box.top).toBeGreaterThanOrEqual(line.getBoundingClientRect().top);
    const name = within(row).getByText(/^Sentinel budget review by/);
    await expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
    // Whom it waits on stays whole, and the one more open requirement is counted (CL-X1).
    const who = within(row).getByText("Sentinel Finance");
    await expect(who.scrollWidth).toBeLessThanOrEqual(who.clientWidth);
    await expect(shown(within(row).getAllByText("+1"))).toHaveLength(1);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/**
 * At 390 px in a list of several processes, a case waiting on the reader shows its mark, its
 * process, and its first requirement with the overdue mark, the requirement's words giving way.
 */
export const SeveralProcessesOverdueOnAPhone: Story = {
  name: "Several processes, overdue, phone",
  globals: phone,
  args: {
    rows: [
      caseRow(7, {
        process_id: GRANT_ID,
        process_name: "Sentinel single audit follow-up",
        summary: summary(
          [
            {
              ...budget,
              waiting_on_you: true,
              waiting_on: "sentinel waiting on you or anyone else with the Grants manager role",
              overdue: true,
            },
          ],
          true,
        ),
      }),
      caseRow(6),
    ],
  },
  play: async ({ canvas }) => {
    const row = canvas.getAllByRole("link")[0] as HTMLElement;
    const box = (text: string) =>
      (shown(within(row).getAllByText(text))[0] as HTMLElement).getBoundingClientRect();
    const process = within(row).getByText("Sentinel single audit follow-up");
    // On the marks' line and inside it: the mark and the process.
    const marks = (process.parentElement as HTMLElement).getBoundingClientRect();
    const inside = (text: string, line: DOMRect) => {
      const b = box(text);
      return b.width > 0 && b.left < line.right && b.bottom <= line.bottom + 1;
    };
    for (const text of ["Waiting on you", process.textContent ?? ""])
      await expect([text, inside(text, marks)]).toEqual([text, true]);
    // On a line of its own below: the requirement's name, whom it waits on, and the overdue mark.
    const requirement = within(row).getByText("Sentinel budget review");
    const line = (requirement.closest(".overflow-hidden") as HTMLElement).getBoundingClientRect();
    await expect(line.top).toBeGreaterThanOrEqual(marks.bottom - 1);
    for (const text of ["Sentinel budget review", "Sentinel Sentinel budget review role"])
      await expect([text, inside(text, line)]).toEqual([text, true]);
    await expect([
      "Overdue",
      inside("Overdue", line),
      box("Overdue").right <= line.right + 1,
    ]).toEqual(["Overdue", true, true]);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/** A case overdue where no requirement shown says so carries the mark itself. */
export const OverdueCaseOnly: Story = {
  name: "Overdue where no requirement says so",
  args: oneRow({ summary: summary([budget], true) }),
  play: async ({ canvas }) => {
    await expect(shown(canvas.getAllByText("Overdue"))).toHaveLength(1);
    await expect(canvas.getByText("Sentinel due 3 October")).toBeVisible();
  },
};

const standardRows = {
  rows: [
    caseRow(20, { summary: summary([{ ...approval, waiting_on_you: true }]) }),
    caseRow(21, { summary: summary([budget, approval]) }),
    caseRow(22, { summary: summary([approval]) }),
    caseRow(23, { final_state: "approved" }),
  ],
};
const rowsOf = (canvas: { getAllByRole: (role: "link") => HTMLElement[] }) =>
  canvas.getAllByRole("link").filter((l) => l.getAttribute("href")?.includes("/cases/"));

/**
 * The row standard at 1440 (VS-1, VS-2): 44 px a line and whole lines more, never clipped, the
 * title at 13 px and 500, an ended case's quieter at 400, the same height focused (owner, 31
 * October: rows measured 36 px with 14 px titles, the superseded CA:143 rule); Waiting on you's
 * 20 px badge stays within its line.
 */
async function rowsKeepTheStandard(canvas: { getAllByRole: (role: "link") => HTMLElement[] }) {
  const rows = rowsOf(canvas);
  await expectRows(rows.slice(0, 3));
  await expectRows(rows.slice(3), { titleWeight: 400 });
}

/** The row standard at 1440. */
export const RowStandardWide: Story = {
  name: "Row standard, wide",
  globals: wide,
  args: standardRows,
  play: async ({ canvas }) => await rowsKeepTheStandard(canvas),
};

/** On a phone a row is at least 44 px and its title 16 px (VS-2). */
export const RowStandardPhone: Story = {
  name: "Row standard, phone",
  globals: phone,
  args: standardRows,
  play: async ({ canvas }) => await rowsKeepTheStandard(canvas),
};

/** An ended case is quieter than work in progress: its title muted, its state plain text. */
export const Ended: Story = {
  name: "An ended case",
  args: oneRow({ final_state: "rejected" }),
  play: async ({ canvas }) => {
    const title = canvas.getByText("Sentinel case title 1234");
    await expect(getComputedStyle(title).fontWeight).toBe("400");
    const [state] = shown(canvas.getAllByText("Rejected"));
    await expect(state?.closest("[data-slot=badge]")).toBeNull();
  },
};

/** A long title gives way to the requirements, which wrap rather than hide. */
export const LongNames: Story = {
  name: "Long title and requirement name",
  globals: wide,
  args: oneRow({
    title:
      "Sentinel replacement laptops, docking stations, and monitors for the design team in the second floor studio",
    summary: summary([
      {
        ...budget,
        name: "Sentinel budget review by the finance office under the delegated authority schedule",
      },
      legal,
      approval,
    ]),
  }),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    await expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    await expect(canvas.getByText("Sentinel approval")).toBeVisible();
  },
};

/** Rows of several processes name each one's process. */
export const SeveralProcesses: Story = {
  name: "Several processes",
  globals: wide,
  args: {
    rows: [
      caseRow(14, { summary: summary() }),
      caseRow(13, {
        process_id: GRANT_ID,
        process_name: "Sentinel grant",
        summary: summary([approval]),
      }),
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("list", { name: "Cases" }).children).toHaveLength(2);
    await expect(canvas.getByText("Sentinel grant")).toBeVisible();
  },
};

/** Grouped: a heading with the group's name and the server's count, each group a list. */
export const Grouped: Story = {
  args: {
    display: { ...listDefaults, group: "final_state" },
    places: {
      ...places,
      groupTotals: [
        { key: "active", name: "Sentinel active", total: 41, shared: 0 },
        { key: "approved", name: "Sentinel approved", total: 7, shared: 0 },
      ],
    },
    rows: [caseRow(14), caseRow(12, { final_state: "approved" })],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Sentinel active 41" })).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "Sentinel approved 7" })).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Sentinel active" }).children).toHaveLength(1);
  },
};

/**
 * Grouped by a field of several values: a case shows in each of its groups, as Linear shows an
 * issue under each label, and each heading says how many of its cases also show elsewhere.
 */
export const SeveralValues: Story = {
  name: "Grouped by several values",
  args: {
    display: { ...listDefaults, group: "stage" },
    places: {
      ...places,
      groupTotals: [
        { key: "legal", name: "Sentinel legal", total: 1, shared: 1 },
        { key: "review", name: "Sentinel review", total: 2, shared: 1 },
      ],
      placements: [
        { id: caseRow(14).id, group_key: "legal", sub_group_key: "" },
        { id: caseRow(14).id, group_key: "review", sub_group_key: "" },
        { id: caseRow(12).id, group_key: "review", sub_group_key: "" },
      ],
    },
    rows: [caseRow(14), caseRow(14), caseRow(12)],
  },
  play: async ({ canvas, userEvent }) => {
    await expect(
      canvas.getByRole("heading", { name: "Sentinel review 2 · 1 also in another group" }),
    ).toBeVisible();
    const legal = canvas.getByRole("list", { name: "Sentinel legal" });
    const review = canvas.getByRole("list", { name: "Sentinel review" });
    await expect(within(legal).getAllByRole("link", { name: /Case 14/ })).toHaveLength(1);
    await expect(within(review).getAllByRole("link")).toHaveLength(2);
    // Selecting a case in one group selects the case, counted once.
    await userEvent.click(within(legal).getByRole("checkbox", { name: "Select Case 14" }));
    await expect(canvas.getByText(/^1 selected/)).toBeVisible();
  },
};

/** Where the story's router is: the address a row's Open went to. */
function Address() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  return <output aria-label="Address">{path}</output>;
}

/**
 * Open from a row's menu goes to that row's case through the router, from either of the groups a
 * case shows in, not by clicking the first link on the page with its address (quality sweep K-15).
 */
export const OpenFromTheMenuWithACaseInTwoGroups: Story = {
  name: "Open from the menu, with a case in two groups",
  globals: wide,
  args: { ...SeveralValues.args },
  decorators: [
    (Story) => (
      <>
        <Story />
        <Address />
      </>
    ),
  ],
  play: async ({ canvas, userEvent }) => {
    const clicked = spyOn(HTMLAnchorElement.prototype, "click");
    const review = canvas.getByRole("list", { name: "Sentinel review" });
    const row = within(review).getByRole("link", { name: /Case 14/ });
    row.focus();
    await userEvent.keyboard("{ContextMenu}");
    const menu = within(await screen.findByRole("menu"));
    await userEvent.click(menu.getByRole("menuitem", { name: "Open" }));
    await waitFor(() =>
      expect(canvas.getByRole("status", { name: "Address" })).toHaveTextContent(
        `/projects/purchasing/cases/${caseRow(14).id}`,
      ),
    );
    await expect(clicked).not.toHaveBeenCalled();
  },
};

/** Grouped by process: the process is the heading, so the rows leave it out. */
export const GroupedByProcess: Story = {
  name: "Grouped by process",
  globals: wide,
  args: {
    display: { ...listDefaults, group: "process" },
    places: {
      ...places,
      groupTotals: [
        { key: caseRow(14).process_id, name: "Sentinel purchase", total: 3, shared: 0 },
        { key: GRANT_ID, name: "Sentinel grant", total: 1, shared: 0 },
      ],
    },
    rows: [caseRow(14), caseRow(13, { process_id: GRANT_ID, process_name: "Sentinel grant" })],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Sentinel grant 1" })).toBeVisible();
    const grant = canvas.getByRole("list", { name: "Sentinel grant" });
    await expect(within(grant).getByRole("link")).not.toHaveTextContent("Sentinel grant");
  },
};

const amount = "attribute:01a14000-0000-7000-8000-00000000a001";
const equipment = "01a14000-0000-7000-8000-00000000b001";

/**
 * Grouped by an Attribute, as the server keys each row, and sub-grouped by timeliness: a group's
 * heading, then each sub-group's under it, indented, each with the server's count.
 */
export const SubGrouped: Story = {
  name: "Grouped by an attribute and sub-grouped",
  globals: wide,
  args: {
    display: {
      ...listDefaults,
      group: "attribute",
      group_attribute: amount,
      sub_group: "timeliness",
    },
    rows: [caseRow(14), caseRow(13), caseRow(12)],
    places: {
      ...places,
      groupTotals: [
        { key: equipment, name: "Sentinel equipment", total: 2, shared: 0 },
        { key: "", name: "", total: 1, shared: 0 },
      ],
      subGroupTotals: [
        { group_key: equipment, key: "overdue", name: "Sentinel overdue", total: 1, shared: 0 },
        { group_key: equipment, key: "not_due", name: "Sentinel not due yet", total: 1, shared: 0 },
        { group_key: "", key: "no_due", name: "Sentinel nothing due", total: 1, shared: 0 },
      ],
      groupKeys: {
        [caseRow(14).id]: equipment,
        [caseRow(13).id]: equipment,
        [caseRow(12).id]: "",
      },
      subGroupKeys: {
        [caseRow(14).id]: "overdue",
        [caseRow(13).id]: "not_due",
        [caseRow(12).id]: "no_due",
      },
    },
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { level: 2, name: "Sentinel equipment 2" }),
    ).toBeVisible();
    await expect(canvas.getByRole("heading", { level: 2, name: "No value 1" })).toBeVisible();
    await expect(
      canvas.getByRole("heading", { level: 3, name: "Sentinel overdue 1" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("list", { name: "Sentinel equipment, Sentinel not due yet" }).children,
    ).toHaveLength(1);
  },
};

/** The reader's columns: an Attribute's value right-aligned beside the title, a column turned off gone. */
export const ChosenColumns: Story = {
  name: "Chosen columns",
  globals: wide,
  args: {
    display: { ...listDefaults, columns: ["number", amount] },
    columnNames: { [amount]: "Sentinel amount" },
    rows: [caseRow(14, { summary: summary() })],
    places: { ...places, columnValues: { [caseRow(14).id]: { [amount]: "12,500.00 USD" } } },
  },
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link");
    await expect(within(row).getByText("12,500.00 USD")).toBeVisible();
    await expect(within(row).queryByText("Sentinel review stage")).toBeNull();
    await expect(within(row).queryByText("Sentinel budget review")).toBeNull();
  },
};

export const MoreToShow: Story = {
  name: "More to show",
  args: { more: { hasNextPage: true, isFetchingNextPage: false, fetchNextPage: fn() } },
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await expect(args.more?.fetchNextPage).toHaveBeenCalled();
  },
};

/** A next page that could not be read says why under the button, which asks again. */
export const MoreFailed: Story = {
  name: "Show more fails",
  args: {
    more: {
      hasNextPage: true,
      isFetchingNextPage: false,
      isFetchNextPageError: true,
      fetchNextPage: fn(),
      error: new ApiError(500, {
        error: { code: "internal", message: "Sentinel the page failed.", request_id: "req-8" },
      }),
    },
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("alert")).toHaveTextContent("Sentinel the page failed.");
    await expect(canvas.getByRole("button", { name: "Show more" })).toBeEnabled();
  },
};

/** Arrow keys and j and k move through the rows, which are one tab stop. */
export const Keyboard: Story = {
  args: { rows: [caseRow(14), caseRow(13), caseRow(12)] },
  play: async ({ canvas, userEvent }) => {
    const rows = canvas.getAllByRole("link");
    await expect(rows.map((row) => row.tabIndex)).toEqual([0, -1, -1]);
    await userEvent.tab();
    await expect(rows[0]).toHaveFocus();
    await userEvent.keyboard("j");
    await expect(rows[1]).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect(rows[2]).toHaveFocus();
    await userEvent.keyboard("k");
    await expect(rows[1]).toHaveFocus();
  },
};

/** From the page, before any row has focus, j and k move through the rows; / is left to the page. */
export const KeyboardFromThePage: Story = {
  args: { rows: [caseRow(14), caseRow(13), caseRow(12)] },
  play: async ({ canvas, userEvent }) => {
    const rows = canvas.getAllByRole("link");
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("j");
    await expect(rows[0]).toHaveFocus();
    await expect(rows[0]).toHaveAttribute("data-active");
    await userEvent.keyboard("j");
    await expect(rows[1]).toHaveFocus();
    await expect(rows[0]).not.toHaveAttribute("data-active");
    await expect(rows[1]).toHaveAttribute("data-active");
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("/");
    await expect(document.body).toHaveFocus();
    await userEvent.keyboard("k");
    await expect(rows[0]).toHaveFocus();
  },
};

/**
 * A case's menu, by a right press or by the menu key on the current row: open it, decide on what
 * waits on the reader, which goes to its decision, and copy its link, which puts the case's
 * address on the clipboard.
 */
export const ContextMenuOnARow: Story = {
  name: "Context menu on a row",
  globals: wide,
  args: oneRow({
    summary: summary([{ ...approval, waiting_on_you: true }, legal]),
  }),
  play: async ({ canvas, userEvent }) => {
    const copied = spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    const row = canvas.getByRole("link");
    row.focus();
    await userEvent.keyboard("{ContextMenu}");
    const menu = within(await screen.findByRole("menu"));
    await waitFor(() =>
      expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
        "Open",
        "Decide on Sentinel approval",
        "Follow",
        "SelectX",
        "Copy link",
      ]),
    );
    await userEvent.click(menu.getByRole("menuitem", { name: "Copy link" }));
    await expect(copied).toHaveBeenCalledWith(
      `${window.location.origin}/projects/purchasing/cases/${caseRow(1234).id}`,
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await expect(row).toHaveFocus();
  },
};

let exportedPicked: readonly string[] = [];

/**
 * The selection bar offers Export CSV where attention is after picking (second review N9): the
 * cases picked, sent once, with what it does in its tip.
 */
export const ExportPicked: Story = {
  name: "Export the cases picked",
  globals: wide,
  args: {
    onExport: async (ids: readonly string[]) => {
      exportedPicked = ids;
    },
  },
  beforeEach: () => {
    exportedPicked = [];
  },
  play: async ({ canvas, userEvent, args }) => {
    await userEvent.click(canvas.getByRole("checkbox", { name: "Select Case 14" }));
    const bar = within(canvas.getByRole("region", { name: "Selected rows" }));
    await userEvent.click(bar.getByRole("button", { name: "Export CSV" }));
    await waitFor(() => expect(exportedPicked).toEqual([args.rows[0]?.id]));
  },
};

/**
 * A reader whose role an administrator kept from exporting is given no onExport by the page
 * (owner, 27 October): the bar offers no Export CSV.
 */
export const NoExportPicked: Story = {
  name: "No export for a role without it",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("checkbox", { name: "Select Case 14" }));
    const bar = within(canvas.getByRole("region", { name: "Selected rows" }));
    await expect(bar.queryByRole("button", { name: "Export CSV" })).toBeNull();
  },
};
