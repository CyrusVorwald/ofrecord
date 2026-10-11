import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import { commandResult, json } from "@/testing/fixtures";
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
  posted,
  projectsQuery,
  storyCase,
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

const wide = { viewport: { value: "wide" } };
const phone = { viewport: { value: "phone" } };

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

/** At 1280 px a row is one line, 36 px tall, its columns at one place down the list. */
export const DenseRowWide: Story = {
  name: "Dense row, wide",
  globals: wide,
  play: async ({ canvas }) => {
    const links = canvas.getAllByRole("link");
    for (const link of links) {
      await expect(link.getBoundingClientRect().height).toBeLessThanOrEqual(36);
    }
    const left = (link: HTMLElement, text: RegExp) =>
      within(link).getByText(text).getBoundingClientRect().left;
    const [first, second] = links as [HTMLElement, HTMLElement];
    await expect(left(first, /^Sentinel case title/)).toBe(left(second, /^Sentinel case title/));
    await expect(left(first, /^Sentinel decide/)).toBe(left(second, /^Sentinel decide/));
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
const pool = "Anyone with the Approver role";

/**
 * Before the case's number each row shows whose it is: a dashed circle for a pool anyone with its
 * role may take, the reader's initials in the accent once they took it, another's initials once
 * they did, and nothing on an assignment that names its person, whose room is kept so the numbers
 * and titles line up. Only a pool and the reader's own open a menu; another's is a named image.
 */
export const OwnerSlotStates: Story = {
  name: "Owner slot states",
  globals: wide,
  args: { rows: owners },
  play: async ({ canvas }) => {
    const items = canvas.getAllByRole("listitem") as HTMLElement[];
    const [poolRow, mine, theirs, direct] = items.map((item) => within(item));
    const take = poolRow?.getByRole("button", { name: pool }) as HTMLElement;
    await expect(take).toHaveAttribute("aria-haspopup", "menu");
    await expect(take).toHaveAttribute("aria-keyshortcuts", "T");
    await expect(take.querySelector(".border-dashed")).not.toBeNull();
    const yours = mine?.getByRole("button", { name: "Taken by you" }) as HTMLElement;
    await expect(yours).toHaveTextContent("AA");
    await expect(yours.querySelector(".bg-brand")).not.toBeNull();
    await expect(yours).toHaveAttribute("aria-keyshortcuts", "Shift+T");
    await expect(theirs?.getByRole("img", { name: "Taken by Rowan Reviewer" })).toHaveTextContent(
      "RR",
    );
    // Beside the snooze control, which every row has.
    const others = (row: typeof theirs) =>
      row?.queryAllByRole("button").filter((b) => b.getAttribute("aria-label") !== "Snooze");
    await expect(others(theirs)).toEqual([]);
    await expect(others(direct)).toEqual([]);
    await expect(direct?.queryByRole("img")).toBeNull();
    // One column: the controls at one place, and the numbers and titles at one place after them.
    const left = (element: Element | null | undefined) => element?.getBoundingClientRect().left;
    const slots = [take, yours, theirs?.getByRole("img", { name: /^Taken by/ })];
    await expect(new Set(slots.map((slot) => left(slot?.parentElement))).size).toBe(1);
    for (const text of [/^Case 3\d/, /^Sentinel case title/]) {
      const lefts = items.map((item) => left(within(item).getByText(text)));
      await expect(new Set(lefts).size).toBe(1);
      await expect(lefts[0]).toBeGreaterThan(left(take) ?? 0);
    }
    // The controls take none of the link's width, and its age stays in view.
    const [first] = canvas.getAllByRole("link") as HTMLElement[];
    await expect(first?.getBoundingClientRect().height).toBeLessThanOrEqual(36);
    await expect(
      within(first as HTMLElement).getByText(/^Waiting since/).parentElement,
    ).toBeVisible();
  },
};

/**
 * The slot's menu holds the one thing the reader may do: Take on a pool, sent on its choice with
 * nothing confirmed first, announcing whom the case then waits on; Release on their own.
 */
export const TakeFromTheSlotMenu: Story = {
  name: "Take from the slot menu",
  args: { rows: owners.slice(0, 2) },
  beforeEach: answered,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: pool }));
    const menu = within(await screen.findByRole("menu"));
    await waitFor(() => expect(menu.getByText(pool)).toBeVisible());
    const take = menu.getByRole("menuitem", { name: /^Take/ });
    await expect(take).toHaveTextContent("TakeT");
    await userEvent.click(take);
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).toMatchObject({ requirement_id: "approval" });
    await expect(posted[0]).not.toHaveProperty("release");
    await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent(headline));
    await userEvent.click(canvas.getByRole("button", { name: "Taken by you" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /^Release/ }));
    await waitFor(() => expect(posted).toHaveLength(2));
    await expect(posted[1]).toMatchObject({ requirement_id: "approval", release: true });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  },
};

/**
 * t takes the pool on the list's current row, and Shift with T releases the reader's own; on a row
 * no one takes, or before any row is current, neither does anything.
 */
export const TakeWithT: Story = {
  name: "Take with t",
  args: { rows: [owners[3], owners[0], owners[1]] as typeof owners },
  beforeEach: answered,
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("t");
    await userEvent.keyboard("j");
    await userEvent.keyboard("t");
    await userEvent.keyboard("{Shift>}T{/Shift}");
    await expect(posted).toEqual([]);
    await userEvent.keyboard("j");
    await expect(canvas.getAllByRole("link")[1]).toHaveAttribute("data-active");
    await userEvent.keyboard("{Shift>}T{/Shift}");
    await expect(posted).toEqual([]);
    await userEvent.keyboard("t");
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).not.toHaveProperty("release");
    await waitFor(() => expect(canvas.getByRole("status")).toHaveTextContent(headline));
    await userEvent.keyboard("j");
    await userEvent.keyboard("t");
    await userEvent.keyboard("{Shift>}T{/Shift}");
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
    await expect(paletteOptions().filter((o) => /^(Take|Release)/.test(o ?? ""))).toEqual([]);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.keyboard("j");
    await expect(canvas.getAllByRole("link")[0]).toHaveAttribute("data-active");
    await openPalette(userEvent);
    const first = (await screen.findAllByRole("group"))[0] as HTMLElement;
    await expect(first).toHaveAccessibleName("Case 34");
    const take = within(first).getByRole("option", { name: /^Take/ });
    await expect(take).toHaveTextContent(claimKeys.take.display);
    await expect(paletteOptions().filter((o) => /^Take/.test(o ?? ""))).toEqual(["Take"]);
    await expect(posted).toEqual([]);
    await userEvent.click(take);
    await waitFor(() => expect(posted).toHaveLength(1));
  },
};

/**
 * Offline, no row says so: the slot still opens its menu, where Take is disabled and the one
 * sentence says why, and nothing lies over a row's link.
 */
export const Offline: Story = {
  globals: wide,
  args: { rows: owners },
  beforeEach: offline,
  play: async ({ canvas, userEvent }) => {
    const sentence = /You are offline/;
    await expect(canvas.queryByText(sentence)).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: pool }));
    const menu = within(await screen.findByRole("menu"));
    await expect(menu.getByRole("menuitem", { name: /^Take/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(screen.getAllByText(sentence)).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // Once the trigger's tip has gone with its focus, each row's title is its link's to press.
    (document.activeElement as HTMLElement | null)?.blur();
    await waitFor(() => {
      for (const link of canvas.getAllByRole("link")) {
        const box = within(link)
          .getByText(/^Sentinel case title/)
          .getBoundingClientRect();
        expect(
          link.contains(document.elementFromPoint(box.left + 4, box.top + box.height / 2)),
        ).toBe(true);
      }
    });
  },
};

/** On a phone the slot is a 44 px target before the row, and the page does not scroll sideways. */
export const PhoneSlotIsATapTarget: Story = {
  name: "Phone slot is a tap target",
  globals: phone,
  args: { rows: owners },
  play: async ({ canvas }) => {
    for (const name of [pool, "Taken by you"]) {
      const box = canvas.getByRole("button", { name }).getBoundingClientRect();
      await expect(box.width).toBeGreaterThanOrEqual(44);
      await expect(box.height).toBeGreaterThanOrEqual(44);
    }
    const [first, , , last] = canvas.getAllByRole("link") as HTMLElement[];
    await expect(first?.getBoundingClientRect().left).toBe(last?.getBoundingClientRect().left);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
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

/** The unread comments on an assigned case mark its row, not a row of their own. */
export const UnreadOnAnAssignment: Story = {
  name: "Unread on an assignment",
  args: {
    rows: [
      assignmentRow(35, { unread_comments: 2 }),
      // A second assignment on the same case leaves the mark to the first.
      assignmentRow(36, {
        case_id: assignmentRow(35).case_id,
        case_number: 35,
        unread_comments: 2,
      }),
    ],
  },
  play: async ({ canvas }) => {
    const [first, second] = canvas.getAllByRole("link") as HTMLElement[];
    await expect(within(first as HTMLElement).getByRole("img", { name: "2 unread" })).toBeVisible();
    await expect(within(second as HTMLElement).queryByRole("img")).toBeNull();
    await expect(canvas.queryByRole("list", { name: "Comments" })).toBeNull();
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

/** Someone in several Projects sees which each case is in. */
export const SeveralProjects: Story = {
  name: "Several projects",
  parameters: { queries: [projectsQuery(grants), ...caseQueries()] },
  args: { rows: [assignmentRow(41), assignmentRow(42, { project_id: grants.id })] },
  play: async ({ canvas }) => {
    const [, second] = canvas.getAllByRole("link");
    await expect(second).toHaveTextContent("Sentinel grants");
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
        ask: "Sentinel add the quote and the justification to Quote and justification.",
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

/** The rows are one tab stop, moved through with the arrow keys. */
export const Keyboard: Story = {
  play: async ({ canvas, userEvent }) => {
    const links = canvas.getAllByRole("link");
    await userEvent.tab();
    await expect(links[0]).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(links[1]).toHaveFocus();
  },
};

/** From the page, before any row has focus, j and k move through the rows; / is left to the page. */
export const KeyboardFromThePage: Story = {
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

/** The menu a right press or Shift with F10 opens on a row, its items' words and keys. */
const menuItems = async () => {
  const menu = await screen.findByRole("menu");
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
};

/**
 * A row's menu, by Shift with F10 on the current row or a right press on any: open it, its
 * decision, take or release it and snooze it with their keys, and copy its link. Take sends on its choice, as t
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
        "SelectX",
        "TakeT",
        "SnoozeH",
        "Copy link",
      ]),
    );
    await expect(within(screen.getByRole("menu")).getByText("Case 34")).toBeVisible();
    await userEvent.click(screen.getByRole("menuitem", { name: /^Take/ }));
    await waitFor(() => expect(posted).toHaveLength(1));
    await expect(posted[0]).not.toHaveProperty("release");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    await userEvent.pointer({ keys: "[MouseRight]", target: second as HTMLElement });
    await waitFor(async () =>
      expect(await menuItems()).toContain(`Release${claimKeys.release.display}`),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  },
};
