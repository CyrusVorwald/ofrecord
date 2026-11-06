import type { AssignmentListItem } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { JSX } from "react";
import { useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import { byCheckGroup, caseTogether, type WorkSignals } from "@/lib/work";
import { signalKey, WorkSignalsContext } from "@/lib/work-signals";
import { commandResult, json } from "@/testing/fixtures";
import { expectRows } from "@/testing/rows";
import {
  assignmentRow,
  caseQueries,
  commandApi,
  grants,
  inPalette,
  never,
  offline,
  openPalette,
  paletteOptions,
  people,
  phone,
  posted,
  projectsQuery,
  storyCase,
  wide,
} from "@/testing/stories";
import { AssignmentList } from "./assignment-list";
import { claimKeys } from "./case/claim-button";

/** As the server orders them: by deadline, then the oldest. */
const rows = [
  assignmentRow(32, {
    due_at: "2026-10-03T09:00:00.000Z",
    due_sentence: "Sentinel it is due on 3 October 2026.",
  }),
  assignmentRow(33),
];

const meta = {
  title: "My work",
  component: AssignmentList,
  parameters: { layout: "fullscreen", queries: [projectsQuery(), ...caseQueries()] },
  args: { rows },
  decorators: [
    (Story) => (
      <main className="flex min-h-svh flex-col">
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof AssignmentList>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each row, under "Waiting on you": the case's number and title, what it asks, its first fact,
 * the deadline's day with the engine's sentence to a screen reader, and how long it has waited.
 */
export const Rows: Story = {
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("heading")).toBeNull();
    const region = within(canvas.getByRole("region", { name: "Waiting on you" }));
    const [first, second] = region.getAllByRole("link") as HTMLElement[];
    await expect(first).toHaveAttribute(
      "href",
      `/projects/purchasing/cases/${rows[0]?.case_id}?requirement=approval`,
    );
    for (const text of [
      "Sentinel case title 32",
      "Sentinel decide on approval 32.",
      "32,000.00 USD",
      "3 Oct",
    ]) {
      await expect(within(first as HTMLElement).getByText(text)).toBeVisible();
    }
    await expect(first).toHaveTextContent("Case 32");
    await expect(first).toHaveTextContent("Sentinel amount: 32,000.00 USD");
    await expect(first).toHaveTextContent("Sentinel it is due on 3 October 2026.");
    await expect(first).not.toHaveTextContent("Reason 32");
    await expect(second).toHaveTextContent("Waiting since 20 September 2026");
    await expect(canvas.queryByText("Purchasing")).toBeNull();
  },
};

/** Rows of three processes, each fact on the second line its own process's (final review INB-X2). */
const byProcess = (
  [
    ["Purchasing", "Amount", "4,200.00 USD"],
    ["Subaward monitoring", "Amount obligated", "120,000.00 USD"],
    ["Single audit follow-up", "Fiscal year end", "30 Jun 2026"],
  ] as const
).map(([process, label, text], i) =>
  assignmentRow(40 + i, {
    process_id: `0190a000-0000-7000-8000-0000000d00${40 + i}`,
    process_name: process,
    facts: [{ label, text }],
  }),
);

/** Each row's second line shows its own process's fact, never another process's. */
export const FactPerProcess: Story = {
  name: "Fact per process",
  globals: wide,
  args: { rows: byProcess },
  play: async ({ canvas }) => {
    const links = within(canvas.getByRole("region", { name: "Waiting on you" })).getAllByRole(
      "link",
    );
    await expect(links).toHaveLength(byProcess.length);
    for (const [i, row] of byProcess.entries()) {
      const link = links[i] as HTMLElement;
      await expect(link).toHaveTextContent(row.case_title);
      for (const [j, other] of byProcess.entries()) {
        const fact = other.facts[0] as { label: string; text: string };
        if (i === j) {
          await expect(within(link).getByText(fact.text)).toBeVisible();
          await expect(link).toHaveTextContent(`${fact.label}: ${fact.text}`);
        } else await expect(link).not.toHaveTextContent(fact.text);
      }
    }
  },
};

/**
 * At 1280 px a row is two lines, about 54 px, as Linear's Inbox rows are: the number and title on
 * the first, at one place down the list, the ask on the second under them; no dividers between.
 */
export const TwoLineRowWide: Story = {
  name: "Two-line row, wide",
  globals: wide,
  play: async ({ canvas }) => {
    const links = canvas.getAllByRole("link");
    for (const link of links) {
      const { height } = link.getBoundingClientRect();
      await expect(height).toBeGreaterThanOrEqual(50);
      await expect(height).toBeLessThanOrEqual(56);
    }
    const left = (link: HTMLElement, text: RegExp) =>
      within(link).getByText(text).getBoundingClientRect().left;
    const [first, second] = links as [HTMLElement, HTMLElement];
    await expect(left(first, /^Sentinel case title/)).toBe(left(second, /^Sentinel case title/));
    await expect(left(first, /^Case 32/)).toBe(left(first, /^Sentinel decide/));
    await expect(getComputedStyle(first).borderBottomWidth).toBe("0px");
  },
};

/** The row standard for a two-line row (VS-1a): 56 px from 768 px, the title 13 px at 500. */
export const RowStandardWide: Story = {
  name: "Row standard, wide",
  globals: wide,
  play: async ({ canvas }) => {
    await expectRows(canvas.getAllByRole("link"), { lines: "two" });
  },
};

/** On a phone a row is at least 44 px and its title 16 px (VS-2). */
export const RowStandardPhone: Story = {
  name: "Row standard, phone",
  globals: phone,
  play: async ({ canvas }) => {
    await expectRows(canvas.getAllByRole("link"), { lines: "two" });
  },
};

/** At 390 px a row is two lines and 44 px tall at the least. */
export const PhoneRowHeight: Story = {
  name: "Row height, phone",
  globals: phone,
  play: async ({ canvas }) => {
    for (const link of canvas.getAllByRole("link")) {
      await expect(link.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    }
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/** A delegator's row the reader may decide for them (2) says whose it is first. */
export const ForADelegator: Story = {
  name: "For a delegator",
  args: { rows: [assignmentRow(36, { on_behalf_of: people.sam.id })] },
  play: async ({ canvas }) => {
    const [row] = canvas.getAllByRole("link") as HTMLElement[];
    await expect(within(row as HTMLElement).getByText("For Sam Lee")).toBeVisible();
  },
};

/** Two rows of one case, the second a delegator's, each with a long title, in a reader's several Projects. */
const forRows = [
  assignmentRow(38, {
    case_title: "Sentinel offsite venue for the planning week in the mountains above the lake",
    requirement_id: "budget",
  }),
  assignmentRow(38, {
    id: "0190a000-0000-7000-8000-0000000a0039",
    case_title: "Sentinel offsite venue for the planning week in the mountains above the lake",
    on_behalf_of: people.rowan.id,
  }),
];
/**
 * "For" and the delegator's name end in an ellipsis before the title gives up half its room, so the
 * two rows of one case read apart, at 390 and 1024 px alike.
 */
const forKeepsTheTitle = (globals: { viewport: { value: string } }): Story => ({
  globals,
  parameters: { queries: [projectsQuery(grants), ...caseQueries()] },
  args: { rows: forRows },
  play: async ({ canvas }) => {
    const [own, theirs] = canvas.getAllByRole("link") as [HTMLElement, HTMLElement];
    const title = within(theirs).getByText(/^Sentinel offsite/);
    const cell = title.parentElement as HTMLElement;
    await expect(title.clientWidth).toBeGreaterThanOrEqual(cell.clientWidth / 2 - 8);
    const whose = within(theirs).getByText("For Rowan Reviewer", { exact: false });
    await expect(whose).toBeVisible();
    await expect(theirs.textContent).not.toBe(own.textContent);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  },
});
export const ForKeepsTheTitlePhone: Story = {
  name: "For keeps the title, phone",
  ...forKeepsTheTitle(phone),
};
export const ForKeepsTheTitleTablet: Story = {
  name: "For keeps the title, tablet",
  ...forKeepsTheTitle({ viewport: { value: "tablet" } }),
};

/** The four owners a row can show (2): the pool's, the reader's, another's who took it, and none. */
const owners = [
  assignmentRow(34, { claimable: true }),
  assignmentRow(35, {
    assignee_actor_id: people.ada.id,
    assignee_role: null,
    claimed_by: people.ada.id,
  }),
  assignmentRow(36, {
    assignee_actor_id: people.rowan.id,
    assignee_role: null,
    claimed_by: people.rowan.id,
    on_behalf_of: people.rowan.id,
  }),
  assignmentRow(37, { assignee_actor_id: people.ada.id, assignee_role: null }),
];
const answered = commandApi(never, () => json(200, commandResult(storyCase())));
const headline = storyCase().evaluation.headline as string;

/**
 * Whose a row is, as Linear shows an assignee: the reader's initials in the accent, another's
 * initials once they took it; a pool no one took, among rows of the reader's own, the pool's dashed
 * circle named by its role (IW-4); an assignment that names its person nothing. No row holds a
 * control, so its age stays in view wherever the pointer is.
 */
export const OwnerMarks: Story = {
  name: "Owner marks",
  globals: wide,
  args: { rows: owners },
  play: async ({ canvas, userEvent }) => {
    await userEvent.unhover(canvas.getAllByRole("link")[0] as HTMLElement);
    const items = canvas.getAllByRole("listitem") as HTMLElement[];
    const [poolRow, mine, theirs, direct] = items.map((item) => within(item));
    await expect(poolRow?.getByRole("img", { name: "Unassigned" })).toBeVisible();
    const yours = mine?.getByRole("img", { name: "Assigned to you" }) as HTMLElement;
    await expect(yours).toHaveTextContent("AA");
    await expect(yours.querySelector(".bg-brand")).not.toBeNull();
    await expect(
      theirs?.getByRole("img", { name: "Assigned to Rowan Reviewer" }),
    ).toHaveTextContent("RR");
    await expect(direct?.queryByRole("img", { name: /^Assigned/ })).toBeNull();
    for (const item of items) {
      await expect(within(item).queryAllByRole("button")).toEqual([]);
      await expect(within(item).queryAllByRole("checkbox")).toEqual([]);
      await expect(within(item).getByText(/^Waiting since/).parentElement).toBeVisible();
    }
  },
};

/**
 * Under the pointer a row is only tinted: no control appears on it and nothing on it gives way, so
 * its age and its owner's mark stay shown.
 */
export const NothingOnHover: Story = {
  name: "Nothing on hover",
  globals: wide,
  args: { rows: owners },
  play: async ({ canvas, userEvent }) => {
    const second = canvas.getAllByRole("link")[1] as HTMLElement;
    await userEvent.hover(second);
    const item = within(second.closest("li") as HTMLElement);
    await expect(item.queryAllByRole("button")).toEqual([]);
    await expect(item.queryAllByRole("checkbox")).toEqual([]);
    await expect(item.getByRole("img", { name: "Assigned to you" })).toBeVisible();
    await expect(item.getByText(/^Waiting since/).parentElement).toBeVisible();
    await userEvent.unhover(second);
  },
};

/**
 * I assigns the reader the pool on the list's current row and, pressed again on the reader's own,
 * unassigns them, as Linear's I does; on a row no one takes, or before any row is current, it does
 * nothing.
 */
export const AssignWithI: Story = {
  name: "Assign with I",
  args: { rows: [owners[3], owners[0], owners[1]] as typeof owners },
  beforeEach: answered,
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("i");
    await userEvent.keyboard("j");
    await userEvent.keyboard("i");
    await expect(posted).toEqual([]);
    await userEvent.keyboard("j");
    await expect(canvas.getAllByRole("link")[1]).toHaveAttribute("data-active");
    await userEvent.keyboard("i");
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).not.toHaveProperty("release");
    await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent(headline));
    await userEvent.keyboard("j");
    await userEvent.keyboard("i");
    await waitFor(() => expect(posted).toHaveLength(2));
    await expect(posted[1]).toMatchObject({ release: true });
  },
};

/**
 * The palette leads with the current row's actions under its case, as Linear's Cmd-K leads with
 * the focused issue's: Take with its key among them, which sends as t does. No row's Take is listed
 * while no row is current.
 */
export const TakeFromThePalette: Story = {
  name: "Take from the palette",
  globals: wide,
  decorators: [inPalette],
  args: { rows: owners },
  beforeEach: answered,
  play: async ({ canvas, userEvent }) => {
    await openPalette(userEvent);
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
    await expect(paletteOptions().filter((o) => /^(Assign|Unassign)/.test(o ?? ""))).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.keyboard("j");
    await expect(canvas.getAllByRole("link")[0]).toHaveAttribute("data-active");
    await openPalette(userEvent);
    const first = (await screen.findAllByRole("group"))[0] as HTMLElement;
    await expect(first).toHaveAccessibleName("Case 34");
    const take = within(first).getByRole("option", { name: /^Assign/ });
    await expect(take).toHaveTextContent(claimKeys.take.display);
    await expect(paletteOptions().filter((o) => /^Assign/.test(o ?? ""))).toEqual(["Assign to me"]);
    await expect(posted).toEqual([]);
    await userEvent.click(take);
    await waitFor(() => expect(posted).toHaveLength(1));
  },
};

/**
 * Offline, no row says so: its menu's Take is disabled and says why, and nothing lies over a row's
 * link.
 */
export const Offline: Story = {
  globals: wide,
  args: { rows: owners },
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const sentence = /You are offline/;
    await expect(canvas.queryByText(sentence)).toBeNull();
    const [first] = canvas.getAllByRole("link") as HTMLElement[];
    await userEvent.pointer({ keys: "[MouseRight]", target: first as HTMLElement });
    const menu = within(await screen.findByRole("menu"));
    await expect(menu.getByRole("menuitem", { name: /^Assign/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    // Once, where it applies: a closed dialog kept on the page holds its own line hidden.
    await expect(screen.getAllByText(sentence).filter((el) => el.checkVisibility())).toHaveLength(
      1,
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    for (const link of canvas.getAllByRole("link")) {
      const box = within(link)
        .getByText(/^Sentinel case title/)
        .getBoundingClientRect();
      await expect(
        link.contains(document.elementFromPoint(box.left + 4, box.top + box.height / 2)),
      ).toBe(true);
    }
  },
};

/** Overdue, Due soon, and Later each lead under a heading when more than one is present. */
export const GroupedByDeadline: Story = {
  name: "Grouped by deadline",
  args: {
    rows: [
      assignmentRow(31, {
        requirement_name: "Sentinel budget review",
        due_at: "2026-09-24T09:00:00.000Z",
        overdue: true,
        due_sentence: "Sentinel it was due 3 days ago.",
      }),
      assignmentRow(34, {
        due_at: "2026-10-03T09:00:00.000Z",
        due_soon: true,
        due_sentence: "Sentinel it is due tomorrow.",
      }),
      ...rows,
    ],
  },
  play: async ({ canvas }) => {
    for (const name of ["Overdue", "Due soon", "Later"]) {
      await expect(canvas.getByRole("heading", { name })).toBeVisible();
    }
    const overdue = within(canvas.getByRole("list", { name: "Overdue" }));
    await expect(overdue.getByText("Overdue")).toBeVisible();
    await expect(overdue.getByRole("link")).toHaveTextContent("Sentinel it was due 3 days ago.");
    await expect(canvas.getByRole("list", { name: "Due soon" }).children).toHaveLength(1);
    await expect(canvas.getByRole("list", { name: "Later" }).children).toHaveLength(2);
  },
};

/**
 * Where every row is shared in a pool, none carries the pool's mark, which would repeat on each and
 * say nothing (IW-4).
 */
export const AllShared: Story = {
  name: "All shared, no pool marks",
  globals: wide,
  args: { rows: [assignmentRow(34, { claimable: true }), assignmentRow(35, { claimable: true })] },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("img", { name: /^Unassigned/ })).toBeNull();
  },
};

/**
 * A row whose case has comments the reader has not read carries the unread dot before its number,
 * as Linear's rows do (IW-6); the comments themselves stay on the case.
 */
export const UnreadComments: Story = {
  name: "Unread comments",
  args: { rows: [assignmentRow(35, { unread_comments: 2 }), assignmentRow(36)] },
  play: async ({ canvas }) => {
    const [first, second] = canvas.getAllByRole("listitem") as HTMLElement[];
    await expect(
      within(first as HTMLElement).getByRole("img", { name: "Unread comments" }),
    ).toBeVisible();
    await expect(
      within(second as HTMLElement).queryByRole("img", { name: "Unread comments" }),
    ).toBeNull();
    await expect(canvas.queryByRole("list", { name: "Comments" })).toBeNull();
  },
};

/**
 * Two requirements of one case sit together in their group, the second under the first saying
 * "Also:", though the server ordered another case between them (IW-6): My work's order
 * (`useWorkOrder`, by `caseTogether`) moves it up.
 */
export const OneCaseTogether: Story = {
  name: "One case's requirements together",
  args: {
    rows: caseTogether([
      assignmentRow(8, { requirement_id: "approval", ask: "Decide on Approval." }),
      assignmentRow(10),
      assignmentRow(8, {
        id: "0190a000-0000-7000-8000-0000000a0108",
        requirement_id: "expedited",
        ask: "Decide on Expedited sign-off.",
      }),
    ]),
  },
  play: async ({ canvas }) => {
    const items = canvas.getAllByRole("listitem") as HTMLElement[];
    await expect(items.map((item) => item.textContent?.match(/Case (\d+)/)?.[1])).toEqual([
      "8",
      "8",
      "10",
    ]);
    await expect(items[1]).toHaveTextContent("Also: Decide on Expedited sign-off.");
    await expect(items[0]).not.toHaveTextContent("Also:");
  },
};

/**
 * An overdue row says the day it was due beside the mark, so seven months late does not read as a
 * day late; the engine's sentence is its tooltip, and the age's tooltip says it is waiting time
 * (IW-5).
 */
export const OverdueSaysSinceWhen: Story = {
  name: "Overdue says since when",
  globals: wide,
  args: {
    rows: [
      assignmentRow(4, {
        overdue: true,
        due_at: "2026-04-01T04:00:00.000Z",
        due_on: "2026-03-31",
        due_sentence: "Sentinel it was due on 31 March 2026.",
      }),
      assignmentRow(2, {
        overdue: true,
        due_at: "2026-10-19T09:00:00.000Z",
        due_sentence: "Sentinel it was due on 19 October 2026.",
      }),
    ],
  },
  play: async ({ canvas }) => {
    const [long, just] = canvas.getAllByRole("listitem") as HTMLElement[];
    await expect(long).toHaveTextContent("Overdue· 31 Mar");
    await expect(just).toHaveTextContent("Overdue· 19 Oct");
    // The sentence and the waiting time on hover, as the lists' titles say them.
    const day = within(long as HTMLElement)
      .getByText("· 31 Mar")
      .closest("[title]");
    await expect(day?.getAttribute("title")).toMatch(/^Sentinel it was due on 31 March 2026\./);
    // And the zone the deadline counts in.
    await expect(day?.getAttribute("title")).toMatch(/ Deadlines count in \S+$/);
    const age = within(just as HTMLElement)
      .getByText(/^Waiting since/)
      .closest("time");
    await expect(age?.getAttribute("title")).toMatch(/^Waiting since 20 Sept?/);
  },
};

/**
 * Selected rows, by x and Shift with J, or a press with Shift, read as one tinted block, rounded
 * at its ends, with no checkbox; the bar shows from two. A press with Shift selects no text.
 */
export const SelectedRows: Story = {
  name: "Selected rows",
  globals: wide,
  args: { rows: owners },
  play: async ({ canvas, userEvent }) => {
    const links = canvas.getAllByRole("link") as HTMLElement[];
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("j");
    await userEvent.keyboard("x");
    await expect(links[0]).toHaveAttribute("data-selected");
    await expect(screen.queryByRole("region", { name: "Selected rows" })).toBeNull();
    await userEvent.keyboard("{Shift>}J{/Shift}");
    await expect(links[1]).toHaveAttribute("data-selected");
    await expect(links[0]).toHaveAttribute("data-run", "first");
    await expect(links[1]).toHaveAttribute("data-run", "last");
    await expect(links[1]).toHaveAttribute("data-active");
    await expect(screen.getByRole("region", { name: "Selected rows" })).toHaveTextContent(
      "2 selected",
    );
    await userEvent.keyboard("{Shift>}");
    await userEvent.click(links[3] as HTMLElement);
    await userEvent.keyboard("{/Shift}");
    for (const link of links) await expect(link).toHaveAttribute("data-selected");
    await expect(links[1]).toHaveAttribute("data-run", "middle");
    await expect(window.getSelection()?.toString() ?? "").toBe("");
    await expect(canvas.queryAllByRole("checkbox")).toEqual([]);
    // Left selected, so axe reads the tinted block and its muted text.
  },
};

/** Show more reads the next rows and moves focus to the first of them. */
export const MoreToShow: Story = {
  name: "More to show",
  render: function Render(args) {
    const [shown, setShown] = useState([assignmentRow(32)]);
    return (
      <AssignmentList
        {...args}
        rows={shown}
        more={{
          hasNextPage: shown.length < 2,
          isFetchingNextPage: false,
          fetchNextPage: () => setShown((r) => [...r, assignmentRow(33)]),
        }}
      />
    );
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(canvas.getAllByRole("link")[1]).toHaveFocus());
  },
};

/**
 * Someone in several Projects sees which each case is in, its number led by the Project's key as
 * the Inbox's rows are, with the Project's name as its tooltip and to a screen reader.
 */
export const SeveralProjects: Story = {
  name: "Several projects",
  parameters: { queries: [projectsQuery(grants), ...caseQueries()] },
  args: { rows: [assignmentRow(41), assignmentRow(42, { project_id: grants.id })] },
  play: async ({ canvas }) => {
    const [first, second] = canvas.getAllByRole("link") as [HTMLElement, HTMLElement];
    await expect(within(first).getByTitle("Purchasing")).toHaveTextContent("PUR");
    await expect(within(second).getByTitle("Sentinel grants")).toHaveTextContent("SG");
    await expect(second).toHaveAccessibleName(/Case 42\s*in Sentinel grants/);
    await expect(second).toHaveAttribute("href", expect.stringContaining("/projects/grants/"));
  },
};

/** At 390 px a long title and a long ask each end in an ellipsis on their own line. */
export const LongAskOnAPhone: Story = {
  name: "Long title and ask, phone",
  globals: phone,
  args: {
    rows: [
      assignmentRow(52, {
        case_title: "Sentinel offsite venue for the planning week in the mountains above the lake",
        ask: "Sentinel add the quote and the justification to Quote.",
        facts: [{ label: "Sentinel amount", text: "30,000.00 USD" }],
      }),
    ],
  },
  play: async ({ canvas }) => {
    const link = canvas.getByRole("link");
    const ask = within(link).getByText(/^Sentinel add the quote/);
    await expect(ask).toBeVisible();
    await expect(ask.scrollWidth).toBeGreaterThan(ask.clientWidth);
    // Two lines: the title's, then the number's and the ask's.
    await expect(link.getBoundingClientRect().height).toBeLessThanOrEqual(64);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/** The menu a right press or Shift with F10 opens on a row, its items' words and keys. */
const menuItems = async () => {
  const menu = await screen.findByRole("menu");
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
};

/**
 * A row's menu, by Shift with F10 on the current row or a right press on any: open it, its
 * decision, take or release it with its key, and copy its link. Take sends on its choice, as t
 * does; Escape closes the menu and leaves the row in focus.
 */
export const ContextMenuOnARow: Story = {
  name: "Context menu on a row",
  globals: wide,
  args: { rows: owners.slice(0, 2) },
  beforeEach: answered,
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("j");
    const [first, second] = canvas.getAllByRole("link") as HTMLElement[];
    await expect(first).toHaveFocus();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    await waitFor(async () =>
      expect(await menuItems()).toEqual([
        "Open",
        "Decide on Sentinel approval 34D",
        "Remind me…⇧H",
        "SelectX",
        "Assign to meI",
        "Copy link",
      ]),
    );
    // The menu settles once open; its label is hidden while it opens.
    await waitFor(() =>
      expect(within(screen.getByRole("menu")).getByText("Case 34")).toBeVisible(),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: /^Assign/ }));
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).not.toHaveProperty("release");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await userEvent.pointer({ keys: "[MouseRight]", target: second as HTMLElement });
    await waitFor(async () =>
      expect(await menuItems()).toContain(`Unassign me${claimKeys.release.display}`),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  },
};

/** What each story row's case Checks found, as `list-work-signals` would answer, by row. */
const found: Record<number, WorkSignals["checks"]> = {
  40: { concerns: 0, unsettled: 0, clear: 2, running: 0, set_up: true },
  41: { concerns: 1, unsettled: 0, clear: 1, running: 0, set_up: true },
  45: { concerns: 0, unsettled: 0, clear: 1, running: 1, set_up: true },
  46: { concerns: 0, unsettled: 0, clear: 0, running: 0, set_up: true },
  43: { concerns: 0, unsettled: 1, clear: 0, running: 0, set_up: true },
  44: { concerns: 2, unsettled: 0, clear: 0, running: 0, set_up: true },
};
const signalsOf = (
  rows: AssignmentListItem[],
  changed: Record<number, string> = {},
): Record<string, WorkSignals> =>
  Object.fromEntries(
    rows.map((r) => [
      signalKey(r),
      {
        checks: found[r.case_number] ?? {
          concerns: 0,
          unsettled: 0,
          clear: 0,
          running: 0,
          set_up: false,
        },
        changed_at: changed[r.case_number] ?? r.since,
      },
    ]),
  );
const withSignals = (signals: Record<string, WorkSignals>) => (Story: () => JSX.Element) => (
  <WorkSignalsContext value={signals}>
    <Story />
  </WorkSignalsContext>
);

const checked = [
  assignmentRow(40),
  assignmentRow(41),
  assignmentRow(42),
  assignmentRow(45),
  assignmentRow(46),
  assignmentRow(43),
  assignmentRow(44),
];

/**
 * Grouped by what the checks found (wave 7, IW-3): a concern first, then not sure or could not
 * run, then nothing, then no checks, each in the server's deadline order, and no group reading as
 * ready. A row with a concern says how many before its ask.
 */
export const ByWhatTheChecksFound: Story = {
  name: "By what the checks found",
  globals: wide,
  // As My work orders them for this grouping (`useWorkOrder`).
  args: {
    rows: byCheckGroup(checked, (r) => signalsOf(checked)[signalKey(r)]?.checks),
    grouping: "checks",
  },
  decorators: [withSignals(signalsOf(checked))],
  play: async ({ canvas }) => {
    const headings = canvas.getAllByRole("heading").map((h) => h.textContent);
    await expect(headings.map((h) => h?.replace(/\d+$/, "").trim())).toEqual([
      "A check found a concern",
      "A check could not answer",
      "Checks still running",
      "Checks found nothing",
      "No check results yet",
      "No checks",
    ]);
    const concerns = within(canvas.getByRole("list", { name: "A check found a concern" }));
    const [first, second] = concerns.getAllByRole("link") as [HTMLElement, HTMLElement];
    await expect(first).toHaveTextContent("Case 41");
    await expect(first).toHaveTextContent("1 concern");
    await expect(second).toHaveTextContent("2 concerns");
    await expect(canvas.queryByText(/ready/i)).toBeNull();
  },
};

/** New or changed since the reader last looked at My work (wave 7, OWN-1). */
export const SinceTheLastLook: Story = {
  name: "Since the last look",
  globals: wide,
  args: {
    rows: [
      assignmentRow(50, { since: "2026-10-21T09:00:00.000Z" }),
      assignmentRow(51),
      assignmentRow(52),
    ],
    seenAt: "2026-10-20T00:00:00.000Z",
  },
  decorators: [
    withSignals(
      signalsOf(
        [
          assignmentRow(50, { since: "2026-10-21T09:00:00.000Z" }),
          assignmentRow(51),
          assignmentRow(52),
        ],
        {
          51: "2026-10-21T10:00:00.000Z",
        },
      ),
    ),
  ],
  play: async ({ canvas }) => {
    const [fresh, changed, same] = canvas.getAllByRole("link") as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    await expect(fresh).toHaveTextContent("New since you last looked");
    await expect(changed).toHaveTextContent("Changed since you last looked");
    await expect(same).not.toHaveTextContent("since you last looked");
  },
};
