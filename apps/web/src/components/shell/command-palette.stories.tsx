import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";
import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import { OFFLINE_REASON } from "@/components/command-button";
import { type DraftSummary, openDrafts } from "@/lib/act-drafts";
import { type Action, inGroup, useActions } from "@/lib/actions";
import { keys } from "@/lib/keys";
import { apple } from "@/lib/platform";
import { sectionsFor } from "@/lib/settings-sections";
import { organizationProcessList, type Project } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import {
  administrator,
  caseListExtras,
  caseRow,
  listQueries,
  mockApi,
  modK,
  never,
  offline,
  openRequirement,
  optionWords,
  PROJECT_ID,
  page,
  paletteOptions,
  processListItem,
  session,
  settled,
  viewRow,
} from "@/testing/stories";
import { CommandPalette } from "./command-palette";
import { PageHeader } from "./page-header";

// cmdk's tests (test/*.test.ts) as stories of the palette, which is cmdk's component on Base UI:
// each names the cmdk test it ports. The scoring's own tests are in @ofrecord/ui.

const purchasing: Project = {
  id: PROJECT_ID,
  name: "Purchasing",
  slug: "purchasing",
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
};

/** What the story's screen offers, changed by a test as a screen's data changes; and what ran. */
let offered: Action[] = [];
const listeners = new Set<() => void>();
const ran: string[] = [];
function show(actions: Action[]) {
  offered = actions;
  for (const listener of listeners) listener();
}
function offer(...groups: [heading: string, labels: string[]][]) {
  show(
    groups.flatMap(([heading, labels]) =>
      inGroup(
        heading,
        labels.map((label) => ({ id: label, label, run: () => ran.push(label) })),
      ),
    ),
  );
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

let client: QueryClient | undefined;
/** A page with a header, whose screen registers what `offer` says, and the address. */
function Page() {
  client = useQueryClient();
  useActions(useSyncExternalStore(subscribe, () => offered));
  const href = useRouterState({ select: (state) => state.location.href });
  return (
    <div className="flex w-full flex-col">
      <PageHeader crumbs={[{ label: "Purchasing" }, { label: "Cases" }]} />
      <main id="main" tabIndex={-1} className="p-6">
        <output aria-label="Address">{decodeURIComponent(href)}</output>
      </main>
    </div>
  );
}

const found = (q: RegExp, rows: ReturnType<typeof caseRow>[]): [RegExp, () => Response] => [
  new RegExp(`GET .*\\/api\\/v1\\/cases\\?(.*&)?q=${q.source}(&|$)`),
  () => json(200, { items: rows, total: rows.length }),
];

const meta = {
  // Also run at full motion, the layers' enter and exit with it (vitest.config.ts, "motion stories").
  tags: ["motion"],
  title: "Shell/Command palette",
  component: CommandPalette,
  parameters: {
    layout: "fullscreen",
    queries: listQueries([
      viewRow({ id: "0190a000-0000-7000-8000-00000000e001", name: "Big spend" }),
    ]),
  },
  args: { projects: [purchasing], project: purchasing, children: <Page /> },
  beforeEach: () => {
    ran.length = 0;
    offer(["Case 12", ["Open Budget review", "Open Legal review", "Open Laptop quote"]]);
    return mockApi([
      found(/12/, [
        caseRow(12, {
          title: "Laptops for the design team",
          summary: {
            active_stages: [],
            open_requirements: [openRequirement({ id: "budget", name: "Budget", overdue: true })],
            overdue: true,
            following: false,
            may_remind: false,
          },
        }),
        caseRow(4, { title: "Laptops for sales", final_state: "approved" }),
      ]),
      [
        /GET .*\/cases\?/,
        () =>
          json(200, {
            items: [],
            next_cursor: null,
            total: 0,
            group_totals: null,
            ...caseListExtras,
          }),
      ],
    ]);
  },
  decorators: [
    (Story) => (
      // Folded, so the page header offers the palette's control, as it does with no sidebar shown.
      <SidebarProvider defaultOpen={false}>
        <Story />
      </SidebarProvider>
    ),
  ],
} satisfies Meta<typeof CommandPalette>;
export default meta;
type Story = StoryObj<typeof meta>;

const palette = () => within(screen.getByRole("dialog", { name: "Search or go to" }));
const field = () => screen.getByRole("combobox", { name: "Search or go to" });
const options = paletteOptions;
/** The option the field's active descendant names: the one Enter presses. */
const highlighted = () => {
  const id = field().getAttribute("aria-activedescendant");
  return id ? optionWords(document.getElementById(id)) : undefined;
};
const opened = async (userEvent: { click: (element: Element) => Promise<void> }) => {
  await userEvent.click(await screen.findByRole("button", { name: "Search or go to" }));
  await waitFor(() => expect(field()).toHaveFocus());
};
/** The status region that says how many cases the search found; the other says nothing matches. */
const count = () => palette().getAllByRole("status").at(-1);
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

/**
 * cmdk's dialog and basic tests: the palette opens from the header's control in a dialog of its
 * own, outside the page, with focus in its field and the first item highlighted, the screen's
 * first, so Enter takes it at once, as Linear's and Slack's do (DECISIONS.md, The command palette
 * highlights its first item). Escape closes it and focus goes back to the control; Ctrl or Cmd
 * with K opens it from anywhere, by the key's place on any layout, once for a key held down, and closes it from its
 * own field.
 */
export const Opens: Story = {
  play: async ({ canvasElement, userEvent }) => {
    await opened(userEvent);
    const dialog = screen.getByRole("dialog", { name: "Search or go to" });
    await expect(canvasElement.contains(dialog)).toBe(false);
    await expect(field()).toHaveAttribute("placeholder", "Search or go to");
    // What is typed is searched for, so it takes no more than a search may hold.
    await expect(field()).toHaveAttribute("maxlength", String(SEARCH_QUERY_MAX));
    await waitFor(() => expect(highlighted()).toBe("Open Budget review"));
    await expect(palette().getByRole("group", { name: "Case 12" })).toBeVisible();
    await expect(options()).toEqual([
      "Open Budget review",
      "Open Legal review",
      "Open Laptop quote",
      "Inbox",
      "My work",
      "Cases in Purchasing",
      "Profile",
      "Preferences",
      "Notifications",
      "Webhooks",
      "Connected accounts",
      "Connected clients",
      "Add webhook",
      "Active",
      "Waiting on me",
      "Overdue",
      "All",
      "Big spend",
      "Sign out",
    ]);

    await userEvent.keyboard("{Escape}");
    await closed();
    const control = screen.getByRole("button", { name: "Search or go to" });
    await expect(control).toHaveFocus();

    await userEvent.keyboard(modK);
    await waitFor(() => expect(field()).toHaveFocus());
    await userEvent.keyboard(modK);
    await closed();
    await expect(control).toHaveFocus();

    // A layout whose K is another letter, and a key held down.
    const press = (init: KeyboardEventInit) =>
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          code: "KeyK",
          [apple ? "metaKey" : "ctrlKey"]: true,
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
    press({ key: "л" });
    await waitFor(() => expect(field()).toHaveFocus());
    press({ key: "л", repeat: true });
    await settled();
    await expect(field()).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await closed();
  },
};

/** A project's process, as every project's read lists it, for the palette to offer by name. */
const definable = [
  organizationProcessList.queryKey,
  page([processListItem({ name: "Sentinel purchase", project_id: PROJECT_ID })]),
];
/** Opens the palette and types the process's name. */
const typeProcess = async (
  userEvent: Parameters<typeof opened>[0] & { keyboard: (text: string) => Promise<void> },
) => {
  await opened(userEvent);
  await userEvent.keyboard("sentinel purch");
};

/**
 * Typed, a process of a project the reader may define opens or edits from the palette (authoring
 * A11), as Linear opens a team's workflow by name, Edit first.
 */
export const OpensAndEditsProcesses: Story = {
  parameters: { queries: [...listQueries([]), [keys.session(), administrator()], definable] },
  play: async ({ userEvent }) => {
    await typeProcess(userEvent);
    const processes = within(await palette().findByRole("group", { name: "Processes" }));
    await expect(processes.getAllByRole("option").map(optionWords)).toEqual([
      "Edit Sentinel purchasePurchasing",
      "Open Sentinel purchase processPurchasing",
    ]);
  },
};

/** One who may not define the project's processes is offered neither. */
export const NoProcessesToDefine: Story = {
  parameters: { queries: [...listQueries([]), definable] },
  play: async ({ userEvent }) => {
    await typeProcess(userEvent);
    await waitFor(() =>
      expect(palette().queryByRole("option", { name: /^Search everything/ })).not.toBeNull(),
    );
    await expect(palette().queryByRole("group", { name: "Processes" })).toBeNull();
  },
};

/**
 * cmdk's basic and group tests: typing filters the items by their labels and keywords, best
 * first, highlights the first match, and hides a group with none; with nothing else matching, the
 * last row searches every case.
 */
export const Filters: Story = {
  play: async ({ userEvent }) => {
    await opened(userEvent);
    // A query never spans a label and its keyword: Overdue, with its keyword "view", is not found.
    await userEvent.keyboard("revi");
    await waitFor(() =>
      expect(options()).toEqual([
        "Open Budget review",
        "Open Legal review",
        "Search everything for revi",
      ]),
    );
    await expect(highlighted()).toBe("Open Budget review");
    await expect(palette().queryByRole("group", { name: "Go to" })).toBeNull();

    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(highlighted()).toBe("Open Legal review"));
    // A new search highlights its first match again.
    await userEvent.keyboard("{Backspace}");
    await waitFor(() => expect(highlighted()).toBe("Open Budget review"));

    // A View is found by the word "view", which it is not called.
    await userEvent.clear(field());
    await userEvent.keyboard("view");
    await waitFor(() => expect(options()).toContain("Active"));
    await expect(options()).toContain("Big spend");
    await expect(options()).not.toContain("My work");

    await userEvent.clear(field());
    await userEvent.keyboard("xqz");
    // Nothing else matches: the way on is every case the search finds, on the search page.
    await waitFor(() => expect(options()).toEqual(["Search everything for xqz"]));
    await expect(highlighted()).toBe("Search everything for xqz");
    await userEvent.clear(field());
    await waitFor(() => expect(highlighted()).toBe("Open Budget review"));
  },
};

/**
 * cmdk's keybind and basic tests: the arrow keys move the highlight across groups and stop at
 * either end, as cmdk's do, and Enter or a press runs an item and closes the palette.
 */
export const Keys: Story = {
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await waitFor(() => expect(highlighted()).toBe("Open Budget review"));
    await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(highlighted()).toBe("Open Budget review"));
    for (const key of ["{ArrowDown}", "{ArrowDown}", "{ArrowDown}"]) await userEvent.keyboard(key);
    await waitFor(() => expect(highlighted()).toBe("Inbox"));
    for (let n = 0; n < 15; n++) await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(highlighted()).toBe("Sign out"));
    for (let n = 0; n < 16; n++) await userEvent.keyboard("{ArrowUp}");
    await waitFor(() => expect(highlighted()).toBe("Open Laptop quote"));
    await userEvent.keyboard("{Enter}");
    await closed();
    await expect(ran).toEqual(["Open Laptop quote"]);

    // An item chosen as the palette opens again, while it is still closing, still runs.
    // Open Laptop quote leads it now, under Recent.
    await opened(userEvent);
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(modK);
    await waitFor(() => expect(ran).toEqual(["Open Laptop quote", "Open Laptop quote"]));
    await userEvent.keyboard("{Escape}");
    await closed();
    ran.length = 1;

    await opened(userEvent);
    await userEvent.click(palette().getByRole("option", { name: "Open Legal review" }));
    await closed();
    await expect(ran).toEqual(["Open Laptop quote", "Open Legal review"]);
  },
};

/**
 * What the palette lists is fixed as it opens: a screen that changes what it offers while the
 * palette is open, as a live event makes it, moves nothing under the reader, and Enter runs what
 * was highlighted. The next opening lists what the screen offers then.
 */
export const HeldWhileOpen: Story = {
  name: "Held while open",
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(highlighted()).toBe("Open Legal review"));
    offer(["Case 12", ["Open Approval", "Open Budget review", "Open Legal review"]]);
    await settled();
    await expect(options().slice(0, 3)).toEqual([
      "Open Budget review",
      "Open Legal review",
      "Open Laptop quote",
    ]);
    await expect(highlighted()).toBe("Open Legal review");
    await userEvent.keyboard("{Enter}");
    await closed();
    await expect(ran).toEqual(["Open Legal review"]);

    await opened(userEvent);
    // Open Legal review leads under Recent, as the reader chose it.
    await expect(options().slice(0, 3)).toEqual([
      "Open Legal review",
      "Open Approval",
      "Open Budget review",
    ]);
  },
};

/**
 * cmdk's progressively rendered group: a number or a title is searched in every Project the
 * reader can read, "#12" as 12, and the cases found arrive under "Matching cases", ranked by the
 * server, each with what the case list's row marks, then the row that searches every case; the
 * count is said. Enter goes to the case.
 */
export const FindsCases: Story = {
  name: "Finds cases",
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await expect(palette().queryByRole("group", { name: "Matching cases" })).toBeNull();
    await userEvent.keyboard("#12");
    const group = await palette().findByRole("group", { name: "Matching cases" });
    const first = await within(group).findByRole("option", { name: /^Case 12/ });
    await expect(first).toHaveTextContent("Case 12Laptops for the design team");
    // The palette lists no requirements, so the case carries the overdue mark itself.
    await expect(first).toHaveTextContent("Overdue");
    await expect(within(group).getByRole("option", { name: /^Case 4/ })).toHaveTextContent(
      "Approved",
    );
    await expect(count()).toHaveTextContent("2 cases match");
    await waitFor(() => expect(highlighted()).toBe(first.textContent));
    await userEvent.keyboard("{Enter}");
    await closed();
    await expect(await screen.findByRole("status", { name: "Address" })).toHaveTextContent(
      `/projects/purchasing/cases/${caseRow(12).id}`,
    );
  },
};

/**
 * While the next search is read, the group says it is searching in place of the cases found for
 * the last one, which cannot be chosen. The count waits for the answer, and the list keeps its
 * height.
 */
export const Searching: Story = {
  beforeEach: () =>
    mockApi([
      found(/12/, [caseRow(12, { title: "Laptops for the design team" })]),
      [/GET .*\/cases\?/, never],
    ]),
  play: async ({ userEvent }) => {
    await opened(userEvent);
    const list = screen.getByRole("listbox");
    // Its layout height, which the dialog's zoom as it opens does not scale.
    const height = list.offsetHeight;
    await userEvent.keyboard("12");
    const group = await palette().findByRole("group", { name: "Matching cases" });
    await within(group).findByRole("option", { name: /^Case 12/ });
    await userEvent.keyboard("zzz");
    await expect(group).toHaveTextContent("Searching");
    await expect(within(group).queryByRole("option")).toBeNull();
    await settled();
    await expect(group).toHaveTextContent("Searching");
    await expect(count()).toHaveTextContent("");
    await expect(list.offsetHeight).toBe(height);
    // Enter at once runs the row under the field, the search of every case for what is typed,
    // never a case found for an earlier search.
    await userEvent.keyboard("{Enter}");
    await closed();
    const address = screen.getByRole("status", { name: "Address", hidden: true });
    await expect(address).toHaveTextContent("/search?q=12zzz");
    await expect(address).not.toHaveTextContent("cases/");
  },
};

/** The cases the server will find for a search, held until the story lets them arrive. */
let arrive: Record<string, () => void> = {};
const held = (q: string, rows: ReturnType<typeof caseRow>[]): [RegExp, () => Promise<Response>] => [
  new RegExp(`GET .*\\/api\\/v1\\/cases\\?(.*&)?q=${q}(&|$)`),
  () =>
    new Promise<Response>((resolve) => {
      arrive[q] = () => resolve(json(200, { items: rows, total: rows.length }));
    }),
];

/** Commands that match "courier" inside their words, and the case the server finds, held. */
const casesArriveHeld = () => {
  arrive = {};
  show([
    ...inGroup("Filter and display", [
      {
        id: "from",
        label: "From: Jonah Whitlock of Quillon County Youth Works",
        keywords: ["filter"],
        strict: true,
        kind: "soft",
        run: () => ran.push("from"),
      },
    ]),
    ...inGroup("Logs", [
      { id: "log", label: "Read the Telecourier log", run: () => ran.push("log") },
      { id: "archive", label: "Open the Telecourier archive", run: () => ran.push("archive") },
    ]),
  ]);
  return mockApi([
    held("courier", [caseRow(15, { title: "Courier account" })]),
    held("courie", [caseRow(15, { title: "Courier account" })]),
    [
      /GET .*\/cases\?/,
      () =>
        json(200, {
          items: [],
          next_cursor: null,
          total: 0,
          group_totals: null,
          ...caseListExtras,
        }),
    ],
  ]);
};

/**
 * A word typed for a case finds the case first (D-8): a filter's value is found only by the starts
 * of its words, a command that matches only inside one of its words follows the cases found, and the
 * highlight moves to the case as it arrives unless the reader has moved it with an arrow: then the
 * order shown holds, and what arrives comes below it, as Slack's does. ⌘K, "courier", Enter: three presses to the case.
 */
export const RanksTheCaseFirst: Story = {
  name: "Ranks the case first",
  beforeEach: casesArriveHeld,
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await userEvent.keyboard("courier");
    await waitFor(() =>
      expect(options()).toEqual([
        "Read the Telecourier log",
        "Open the Telecourier archive",
        "Search everything for courier",
      ]),
    );
    await waitFor(() => expect(arrive.courier).toBeDefined());
    arrive.courier?.();
    await waitFor(() =>
      expect(options()).toEqual([
        "Case 15Courier account",
        "Read the Telecourier log",
        "Open the Telecourier archive",
        "Search everything for courier",
      ]),
    );
    await waitFor(() => expect(highlighted()).toBe("Case 15Courier account"));
    // ↓ with the case already shown moves to the next row, and nothing reorders under it.
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(highlighted()).toBe("Read the Telecourier log"));
    await expect(options()).toEqual([
      "Case 15Courier account",
      "Read the Telecourier log",
      "Open the Telecourier archive",
      "Search everything for courier",
    ]);

    // Moved by an arrow, the highlight stays where the reader put it as the cases arrive.
    await userEvent.keyboard("{Backspace}");
    await waitFor(() => expect(arrive.courie).toBeDefined());
    const first = highlighted();
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(highlighted()).not.toBe(first));
    const moved = highlighted();
    arrive.courie?.();
    await waitFor(() => expect(options()).toContain("Case 15Courier account"));
    await expect(highlighted()).toBe(moved);
    // It arrives below every row held, the search of every case included.
    await expect(options().at(-1)).toBe("Case 15Courier account");
    await expect(options().indexOf("Case 15Courier account")).toBeGreaterThan(
      options().indexOf(moved ?? ""),
    );
  },
};

/**
 * Moved by arrows to "Search everything", the highlight stays on it as a case arrives, and the case
 * comes below it: Enter searches, as the reader chose, and never opens the case (command-palette.md,
 * Late results below).
 */
export const SearchRowKeepsTheHighlight: Story = {
  beforeEach: casesArriveHeld,
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await userEvent.keyboard("courie");
    await waitFor(() => expect(arrive.courie).toBeDefined());
    await waitFor(() => expect(options()).toContain("Search everything for courie"));
    for (let i = 0; i < 5 && highlighted() !== "Search everything for courie"; i++)
      await userEvent.keyboard("{ArrowDown}");
    await expect(highlighted()).toBe("Search everything for courie");
    arrive.courie?.();
    await waitFor(() => expect(options()).toContain("Case 15Courier account"));
    await settled();
    await expect(highlighted()).toBe("Search everything for courie");
    await expect(options().at(-1)).toBe("Case 15Courier account");
    await userEvent.keyboard("{Enter}");
    await closed();
    const address = screen.getByRole("status", { name: "Address", hidden: true });
    await expect(address).toHaveTextContent("/search?q=courie");
  },
};

let searches = 0;
/** The cases found stay while a live event has them read again. */
export const ReadAgain: Story = {
  name: "Cases found, read again",
  beforeEach: () => {
    searches = 0;
    return mockApi([
      [
        /GET .*\/cases\?/,
        () => (searches++ === 0 ? json(200, { items: [caseRow(12)], total: 1 }) : never()),
      ],
    ]);
  },
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await userEvent.keyboard("12");
    const group = await palette().findByRole("group", { name: "Matching cases" });
    await within(group).findByRole("option", { name: /^Case 12/ });
    void client?.invalidateQueries();
    await waitFor(() => expect(searches).toBe(2));
    await expect(within(group).getByRole("option", { name: /^Case 12/ })).toBeVisible();
  },
};

/** A search that fails says why, not that nothing matches. */
export const SearchFailed: Story = {
  name: "Search failed",
  beforeEach: () =>
    mockApi([
      [/GET .*\/cases\?/, () => json(403, failure("forbidden", "Sentinel you cannot search."))],
    ]),
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await userEvent.keyboard("xqz");
    await expect(await palette().findByRole("alert")).toHaveTextContent(
      "Sentinel you cannot search.",
    );
  },
};

/**
 * Offline a search waits for the connection and says so, never that nothing matches, and signing
 * out, which needs the connection, is shown disabled with why.
 */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ userEvent }) => {
    await opened(userEvent);
    const signOut = screen.getByRole("option", { name: /^Sign out/ });
    await expect(signOut).toHaveAttribute("aria-disabled", "true");
    await expect(signOut).toHaveTextContent(OFFLINE_REASON);
    await userEvent.keyboard("12");
    const group = await palette().findByRole("group", { name: "Matching cases" });
    await waitFor(() => expect(group).toHaveTextContent("Waiting for a connection"));
    await expect(count()).toHaveTextContent("");
  },
};

/** An item that leaves focus on the page's body sends it to the page's content. */
export const FocusAfterAnItem: Story = {
  name: "Focus after an item runs",
  play: async ({ userEvent }) => {
    show(
      inGroup("Case 12", [
        {
          id: "blur",
          label: "Leave focus nowhere",
          // As a page that goes away with the control focus went back to.
          run: async () => {
            await new Promise((resolve) => setTimeout(resolve, 100));
            (document.activeElement as HTMLElement | null)?.blur();
          },
        },
      ]),
    );
    await opened(userEvent);
    await userEvent.keyboard("{Enter}");
    await closed();
    await waitFor(() => expect(document.getElementById("main")).toHaveFocus());
  },
};

/**
 * For a reader who may start a case, New case leads the palette, so "new" or "start" finds it
 * above an order or a view that holds the word; it goes to the form and sends nothing, and is not
 * offered on the form's page.
 */
/** New case's option off a project's page, which names no project. */
const NEW_CASE = "New case";

export const NewCase: Story = {
  name: "New case",
  parameters: {
    queries: [
      ...listQueries(),
      [
        keys.session(),
        {
          ...session(),
          permissions: { organization: [], projects: { [PROJECT_ID]: ["project.write"] } },
        },
      ],
    ],
  },
  play: async ({ userEvent }) => {
    offer(["Order", ["Order: Started, newest first", "Order: Started, oldest first"]]);
    for (const typed of ["new", "start"]) {
      await opened(userEvent);
      await userEvent.keyboard(typed);
      await waitFor(() => expect(options()[0]).toBe(NEW_CASE));
      await expect(highlighted()).toBe(NEW_CASE);
      await userEvent.keyboard("{Escape}");
      await closed();
    }
    await opened(userEvent);
    await userEvent.keyboard("new{Enter}");
    await closed();
    // Off a project's page, New case goes across the projects (CMP-8).
    await expect(screen.getByRole("status", { name: "Address" })).toHaveTextContent("/new");
    // Not on the new case page itself.
    await opened(userEvent);
    await userEvent.keyboard("new");
    await waitFor(() => expect(options()).toContain("Order: Started, newest first"));
    await expect(options()).not.toContain(NEW_CASE);
  },
};

const openDraft = (n: number): DraftSummary => ({
  id: `0190a000-0000-7000-8000-0000000000d${n}`,
  operation: "create-comment",
  status: "open",
  confirmation: `Sentinel draft ${n}.`,
  why: ["text"],
  drafted_via: "mcp:claude-code",
  drafted_by: "Claude Code",
  edited: false,
  project_id: PROJECT_ID,
  case_id: null,
  subject: null,
  url: "",
  created_at: "2026-10-14T09:00:00.000Z",
});

/**
 * Needs attention leads the palette, above the current row's own actions, as Claude puts a pending
 * approval first: each open Draft by what sending it does, and Enter on the first opens it.
 */
export const NeedsAttention: Story = {
  name: "Needs attention first",
  parameters: {
    queries: [...listQueries(), [openDrafts.queryKey, { items: [openDraft(1), openDraft(2)] }]],
  },
  play: async ({ userEvent }) => {
    await opened(userEvent);
    const attention = palette().getByRole("group", { name: "Needs attention" });
    const row = palette().getByRole("group", { name: "Case 12" });
    await expect(palette().getAllByRole("group")[0]).toBe(attention);
    await expect(attention.compareDocumentPosition(row)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await waitFor(() => expect(highlighted()).toContain("Sentinel draft 1."));
    await expect(
      options()
        .slice(0, 3)
        .map((o) => o?.split(".")[0]),
    ).toEqual(["Sentinel draft 1", "Sentinel draft 2", "Open Budget review"]);
    await userEvent.keyboard("{Enter}");
    await closed();
    await expect(screen.getByRole("status", { name: "Address" })).toHaveTextContent(
      "/drafts/0190a000-0000-7000-8000-0000000000d1",
    );
  },
};

/**
 * The settings come from the one map the settings area reads: on Projects an administrator is
 * offered every other section they see, each found by its words ("webhook"), and not Projects, the
 * page they are on, nor its New project, which the page offers itself; Invite people opens Members
 * with its form. One case found is said in the singular.
 */
export const OnSettings: Story = {
  name: "On the settings pages",
  parameters: {
    url: "/settings/projects",
    queries: [...listQueries(), [keys.session(), administrator()]],
  },
  beforeEach: () => mockApi([found(/7/, [caseRow(7)])]),
  play: async ({ userEvent }) => {
    await opened(userEvent);
    const seen = sectionsFor(administrator()).filter((s) => s !== "Projects");
    for (const section of seen) await expect(options()).toContain(section);
    await expect(options()).not.toContain("Projects");
    // The page shown offers its own action, New project, with its key; the palette does not repeat it.
    await expect(options()).not.toContain("New project");
    await userEvent.keyboard("webhook");
    await waitFor(() => expect(highlighted()).toBe("Webhooks"));
    await userEvent.clear(field());
    await userEvent.keyboard("invite");
    await waitFor(() => expect(highlighted()).toBe("Invite people"));
    await userEvent.keyboard("{Enter}");
    await closed();
    await expect(screen.getByRole("status", { name: "Address" })).toHaveTextContent(
      "/settings/members?invite=true",
    );
    await opened(userEvent);
    await userEvent.keyboard("7");
    await waitFor(() => expect(count()).toHaveTextContent("1 case matches"));
  },
};

const monitoring: Project = {
  ...purchasing,
  id: "0190a000-0000-7000-8000-0000000000f2",
  name: "Subrecipient monitoring",
  slug: "subrecipient-monitoring",
};

/**
 * A search finds the cases of every Project the reader can read, in the server's one order, each
 * led by its Project's key as the Inbox's rows are, and opens the case in its own Project.
 */
export const AcrossProjects: Story = {
  name: "Across projects",
  args: { projects: [purchasing, monitoring] },
  beforeEach: () =>
    mockApi([
      found(/Quillon/, [
        caseRow(8, { project_id: monitoring.id, title: "Quillon County Youth Works" }),
        caseRow(3, { title: "Quillon catering" }),
      ]),
    ]),
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await userEvent.keyboard("Quillon");
    const group = await palette().findByRole("group", { name: "Matching cases" });
    const rows = await within(group).findAllByRole("option");
    await expect(rows.map(optionWords)).toEqual([
      "SMCase 8 in Subrecipient monitoringQuillon County Youth Works",
      "PURCase 3 in PurchasingQuillon catering",
    ]);
    await expect(options().at(-1)).toBe("Search everything for Quillon");
    await userEvent.keyboard("{Enter}");
    await closed();
    await expect(screen.getByRole("status", { name: "Address" })).toHaveTextContent(
      `/projects/subrecipient-monitoring/cases/${caseRow(8).id}`,
    );
  },
};

/** A screen's group may have the heading of another; each keeps its items. */
export const SameHeading: Story = {
  name: "Two groups with one heading",
  play: async ({ userEvent }) => {
    const errors: unknown[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => errors.push(args.join(" "));
    try {
      offer(["Go to", ["Open Budget review"]]);
      await opened(userEvent);
      await expect(palette().getAllByRole("group", { name: "Go to" })).toHaveLength(2);
      await userEvent.keyboard("r");
      await waitFor(() => expect(options()).toContain("Open Budget review"));
      await expect(options()).toContain("Cases in Purchasing");
      await expect(errors.filter((e) => String(e).includes("same key"))).toEqual([]);
    } finally {
      console.error = error;
    }
  },
};

/**
 * At 390 px the header's control and each item are 44 px, and the palette is a sheet over the
 * whole screen with a Cancel that closes it and a list that fills it.
 */
export const Phone: Story = {
  tags: ["touch", "touch-motion"],
  globals: { viewport: { value: "phone" } },
  play: async ({ userEvent }) => {
    const control = await screen.findByRole("button", { name: "Search or go to" });
    await expect(control.getBoundingClientRect().height).toBe(44);
    await opened(userEvent);
    const first = palette().getAllByRole("option")[0] as HTMLElement;
    const dialog = screen.getByRole("dialog", { name: "Search or go to" });
    // Measured once the palette has grown in.
    await waitFor(() => expect(first.getBoundingClientRect().height).toBeGreaterThanOrEqual(44));
    await waitFor(() => expect(dialog.getBoundingClientRect().height).toBe(window.innerHeight));
    await expect(dialog.getBoundingClientRect().top).toBe(0);
    await expect(screen.getByRole("listbox").getBoundingClientRect().height).toBeGreaterThan(288);
    const cancel = palette().getByRole("button", { name: "Cancel" });
    await expect(cancel.getBoundingClientRect().height).toBe(44);
    await userEvent.click(cancel);
    await closed();
  },
};

/**
 * What the reader chose last leads the palette under Recent while nothing is typed, newest first,
 * five at most, each once, and as the page offers it now; typing finds it in its own group again.
 */
export const Recents: Story = {
  play: async ({ userEvent }) => {
    for (const label of ["Open Legal review", "Open Budget review"]) {
      await opened(userEvent);
      await userEvent.click(palette().getByRole("option", { name: label }));
      await closed();
    }
    await opened(userEvent);
    await waitFor(() => expect(palette().getByRole("group", { name: "Recent" })).toBeVisible());
    await expect(options().slice(0, 3)).toEqual([
      "Open Budget review",
      "Open Legal review",
      "Open Laptop quote",
    ]);
    await expect(
      within(palette().getByRole("group", { name: "Case 12" })).getAllByRole("option"),
    ).toHaveLength(1);
    await userEvent.keyboard("{Enter}");
    await closed();
    await expect(ran).toEqual(["Open Legal review", "Open Budget review", "Open Budget review"]);

    // An item the page no longer offers is not offered again.
    offer(["Case 12", ["Open Laptop quote"]]);
    await opened(userEvent);
    await expect(palette().queryByRole("group", { name: "Recent" })).toBeNull();
    await userEvent.keyboard("legal");
    await expect(options()).not.toContain("Open Legal review");
  },
};

/**
 * Nothing that writes leads the palette as it opens, since Enter takes the first item at once
 * (DECISIONS.md, The command palette highlights its first item): in its group a write comes after
 * what goes or focuses, a Recent group of writes alone comes below the first group led by neither,
 * and with the rows selected offering writes alone Enter runs nothing until the reader moves.
 */
export const WritesNeverLead: Story = {
  name: "Writes never lead",
  beforeEach: () => {
    show([
      ...inGroup("This list", [
        { id: "export", label: "Export cases as CSV", kind: "soft", run: () => ran.push("export") },
        { id: "overdue", label: "Show Overdue", run: () => ran.push("overdue") },
      ]),
    ]);
  },
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await waitFor(() => expect(highlighted()).toBe("Show Overdue"));
    await expect(options().slice(0, 2)).toEqual(["Show Overdue", "Export cases as CSV"]);
    // Chosen, the export is Recent, and leads nothing.
    await userEvent.click(palette().getByRole("option", { name: "Export cases as CSV" }));
    await closed();
    await opened(userEvent);
    await waitFor(() => expect(palette().getByRole("group", { name: "Recent" })).toBeVisible());
    await expect(palette().getAllByRole("group")[0]).toBe(
      palette().getByRole("group", { name: "This list" }),
    );
    await userEvent.keyboard("{Enter}");
    await closed();
    await expect(ran).toEqual(["export", "overdue"]);

    // The rows selected, offering writes alone: Enter as it opens runs nothing.
    show([
      ...inGroup("2 cases", [
        {
          id: "follow-picked",
          label: "Follow 2 cases",
          kind: "soft",
          scope: "selection",
          target: "2 cases",
          run: () => ran.push("follow"),
        },
      ]),
    ]);
    await opened(userEvent);
    await waitFor(() => expect(options()).toEqual(["Follow 2 cases"]));
    await settled();
    await expect(highlighted()).toBeUndefined();
    await userEvent.keyboard("{Enter}");
    await settled();
    await expect(ran).toEqual(["export", "overdue"]);
    // Typed, the match leads; cleared again, Enter still runs nothing until an arrow chooses.
    await userEvent.keyboard("fo");
    await waitFor(() => expect(highlighted()).toBe("Follow 2 cases"));
    await userEvent.keyboard("{Backspace}{Backspace}");
    await waitFor(() => expect(field()).toHaveValue(""));
    await userEvent.keyboard("{Enter}");
    await settled();
    await expect(ran).toEqual(["export", "overdue"]);
    await expect(screen.getByRole("dialog", { name: "Search or go to" })).toBeVisible();
    await userEvent.keyboard("{ArrowDown}");
    await waitFor(() => expect(highlighted()).toBe("Follow 2 cases"));
    await userEvent.keyboard("{Enter}");
    await closed();
    await expect(ran).toEqual(["export", "overdue", "follow"]);
  },
};

/**
 * An action the page cannot take now is listed, disabled, with why in place of its detail; Enter
 * on it runs nothing.
 */
export const DisabledWithReason: Story = {
  name: "Disabled with reason",
  beforeEach: () => {
    show([
      ...inGroup("This view", [
        {
          id: "save",
          label: "Save changes",
          enabled: false,
          disabledReason: "Sentinel saving needs a connection.",
          run: () => ran.push("Save changes"),
        },
      ]),
    ]);
  },
  play: async ({ userEvent }) => {
    await opened(userEvent);
    const save = palette().getByRole("option", { name: /^Save changes/ });
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await expect(save).toHaveTextContent("Sentinel saving needs a connection.");
    // Found by name, it is highlighted; as the palette opens, an action that can run leads instead.
    await userEvent.keyboard("save changes");
    await waitFor(() => expect(highlighted()).toMatch(/^Save changes/));
    await userEvent.keyboard("{Enter}");
    await settled();
    await expect(screen.getByRole("dialog", { name: "Search or go to" })).toBeVisible();
    await expect(ran).toEqual([]);
  },
};

/** A Party found by name, and no case: what the record search and the case search answer. */
const partyFound = (
  title: string,
  check: (request: Request) => void = () => {},
): Parameters<typeof mockApi>[0] => [
  [
    /GET .*\/record-search\?/,
    (request) => {
      check(request);
      return json(200, {
        items: [
          {
            id: "0190a000-0000-7000-8000-0000000003a1",
            title,
            object_id: "0190a000-0000-7000-8000-0000000000d9",
            object_slug: "party",
            object_name: "Party",
            project_id: null,
          },
        ],
        total: 1,
      });
    },
  ],
  [
    /GET .*\/cases\?/,
    () =>
      json(200, {
        items: [],
        next_cursor: null,
        total: 0,
        group_totals: null,
        ...caseListExtras,
      }),
  ],
];

/**
 * Records found by name (wave 7): one `search-records` read across the Project's objects and the
 * organization's, under "Matching records", each with its object's name; Enter opens its page.
 */
export const FindsRecords: Story = {
  name: "Finds records",
  beforeEach: () => mockApi(partyFound("Brindle Creek Food Pantry")),
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await userEvent.keyboard("Brindle");
    await palette().findByRole("group", { name: "Matching records" });
    // The group says it is searching first, as "Matching cases" does, then the records arrive.
    const option = await palette().findByRole("option", { name: /^Brindle Creek Food Pantry/ });
    await expect(option).toHaveTextContent("Party");
    await userEvent.click(option);
    await closed();
    await expect(await screen.findByRole("status", { name: "Address" })).toHaveTextContent(
      "/projects/purchasing/objects/party/records/0190a000-0000-7000-8000-0000000003a1",
    );
  },
};

/**
 * Outside a Project the palette still finds records, across every Project the reader reads, and
 * its last row, with no case matching, opens the search page's Records tab rather than saying
 * nothing matches (review S4).
 */
export const FindsRecordsOutsideAProject: Story = {
  name: "Finds records outside a project",
  args: { project: undefined },
  beforeEach: () =>
    mockApi(
      partyFound("Juniper Ridge Food Bank", (request) =>
        // No Project is named: the search spans every one the reader reads.
        expect(new URL(request.url).searchParams.has("project_id")).toBe(false),
      ),
    ),
  play: async ({ userEvent }) => {
    await opened(userEvent);
    await userEvent.keyboard("Juniper");
    await palette().findByRole("option", { name: /^Juniper Ridge Food Bank/ });
    const row = await palette().findByRole("option", { name: /^Search everything for Juniper/ });
    await waitFor(() => expect(row).not.toHaveTextContent("Nothing matches"));
    await userEvent.click(row);
    await closed();
    await expect(await screen.findByRole("status", { name: "Address" })).toHaveTextContent(
      "/search?q=Juniper&type=records",
    );
  },
};
