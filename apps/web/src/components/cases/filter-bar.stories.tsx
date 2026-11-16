import type { QueryFilter } from "@ofrecord/schemas/query";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { ApiError } from "@/lib/api";
import { type CasesSearch, listDefaults } from "@/lib/case-list";
import { fieldOf, type ListField } from "@/lib/query-fields";
import { QueryWhenContext } from "@/lib/query-when";
import { objectList, recordOptions } from "@/lib/tables";
import { json } from "@/testing/fixtures";
import {
  caseListExtras,
  inPalette,
  listQueries,
  manyParties,
  mockApi,
  objectRow,
  openFieldEditor,
  openPalette,
  PROCESS_ID,
  PROJECT_ID,
  page,
  pagedRecords,
  partyObject,
  people,
  purchaseProcessQuery,
  recordRow,
  refused,
  setDefaultRefused,
  settled,
  VIEW_CHANGED,
  wide,
} from "@/testing/stories";
import { FilterBar } from "./filter-bar";

const meta = {
  title: "Cases/Filter bar",
  component: FilterBar,
  parameters: { layout: "fullscreen", queries: listQueries() },
  args: {
    projectId: PROJECT_ID,
    search: {},
    cleared: {},
    go: fn(),
    display: {
      display: listDefaults,
      onChange: fn(),
      differs: false,
      onReset: fn(),
      fields: [],
    },
    fields: [],
  },
  // The bar reads the address the page holds; here, the story's own.
  render: function Render(args) {
    const [search, setSearch] = useState<CasesSearch>(args.search);
    return (
      <main className="flex flex-col">
        <FilterBar
          {...args}
          search={search}
          go={(next, options) => {
            args.go(next, options);
            setSearch(next);
          }}
        />
      </main>
    );
  },
} satisfies Meta<typeof FilterBar>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the Filter menu, as a press does, and waits for its search to take focus; answers its trigger. */
async function openFilter(
  canvas: ReturnType<typeof within>,
  userEvent: { click: (element: Element) => Promise<void> },
) {
  const trigger = canvas.getByRole("combobox", { name: "Filter" });
  await userEvent.click(trigger);
  const find = await within(document.body).findByRole("combobox", { name: "Filter by" });
  await waitFor(() => expect(find).toHaveFocus());
  return trigger;
}

/** Nothing set: the search, one Filter control, and the display with its order. */
export const NoFilters: Story = {
  name: "No filters",
  globals: wide,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("searchbox", { name: "Search cases" })).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Filter" })).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Display · Last changed first" }),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Clear filters" })).toBeNull();
  },
};

/** The Filter menu finds a value as it is typed; the chosen one becomes a chip, and focus returns. */
export const ChoosingAFilter: Story = {
  name: "Choosing a filter",
  globals: wide,
  play: async ({ canvas, args, userEvent }) => {
    const trigger = await openFilter(canvas, userEvent);
    await userEvent.keyboard("Sam");
    // A person is a value of Waiting on and of Started by, each under its field's name.
    const under = (field: string) =>
      within(screen.getByRole("group", { name: field })).getByRole("option", { name: "Sam Lee" });
    await waitFor(() => expect(under("Waiting on")).toBeVisible());
    await expect(under("Started by")).toBeVisible();
    // Each says its path while typing, as Linear's "Status › Backlog"; the name stays the label.
    await waitFor(() =>
      expect([...document.querySelectorAll("[role=option]")].map((o) => o.textContent)).toEqual([
        "Waiting on › Sam Lee",
        "Started by › Sam Lee",
      ]),
    );
    await userEvent.keyboard("{Enter}");
    await expect(args.go).toHaveBeenLastCalledWith({ assignee_actor_id: people.sam.id }, undefined);
    await expect(canvas.getByText("Waiting on: Sam Lee")).toBeVisible();
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/** "No one" is the last value of Waiting on, the cases where no one can act (CL-1); one value at a time. */
export const WaitingOnNoOne: Story = {
  name: "Waiting on no one",
  globals: wide,
  args: { search: { assignee_actor_id: "me" } },
  play: async ({ canvas, args, userEvent }) => {
    const trigger = await openFilter(canvas, userEvent);
    await userEvent.keyboard("No one");
    const option = await screen.findByRole("option", { name: "No one" });
    await expect(
      within(screen.getByRole("group", { name: "Waiting on" })).getByRole("option", {
        name: "No one",
      }),
    ).toBe(option);
    await userEvent.keyboard("{Enter}");
    await expect(args.go).toHaveBeenLastCalledWith(
      { assignee_actor_id: undefined, no_one_able: true, waiting_on_role: undefined },
      undefined,
    );
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/**
 * A Role's pool is a value of Waiting on after the people, each Role the processes ask (wave 7,
 * RL-4): "fin" finds "Finance role" in three presses, one value at a time, and its chip says so.
 */
export const WaitingOnARole: Story = {
  name: "Waiting on a role",
  globals: wide,
  args: { search: { assignee_actor_id: "me" } },
  // The roles come from the list's own grouping by whom a case waits on (review N9).
  beforeEach: () =>
    mockApi([
      [
        /GET .*\/cases\?/,
        () =>
          json(200, {
            ...caseListExtras,
            items: [],
            next_cursor: null,
            total: 7,
            group_totals: [
              { key: "role:Finance", name: "Finance role", total: 7, shared: 0 },
              { key: "none", name: "No one can act", total: 1, shared: 0 },
            ],
          }),
      ],
    ]),
  play: async ({ canvas, args, userEvent }) => {
    const trigger = await openFilter(canvas, userEvent);
    await userEvent.keyboard("fin");
    const option = await screen.findByRole("option", { name: "Finance role" });
    await expect(
      within(screen.getByRole("group", { name: "Waiting on" })).getByRole("option", {
        name: "Finance role",
      }),
    ).toBe(option);
    // The roles arrive with the list's grouping a moment after the menu opens; the first match
    // is highlighted once they are in.
    await waitFor(() => expect(option).toHaveAttribute("data-highlighted"));
    await userEvent.keyboard("{Enter}");
    await expect(args.go).toHaveBeenLastCalledWith(
      { assignee_actor_id: undefined, no_one_able: undefined, waiting_on_role: "Finance" },
      undefined,
    );
    await expect(canvas.getByText("Waiting on: Finance role")).toBeVisible();
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/**
 * Each set filter is a chip that clears on its own; a stage, from Insights or a View, is a
 * condition's chip named from the process's stages (web-16). At 1280 the row shows the first
 * three whole, and "+2" opens the other two (web-19).
 */
export const EachFilterSet: Story = {
  name: "Each filter set and cleared",
  globals: wide,
  args: {
    search: {
      process_id: PROCESS_ID,
      final_state: "active",
      assignee_actor_id: people.sam.id,
      overdue: true,
      stage_id: "review",
    },
  },
  parameters: { queries: [...listQueries(), purchaseProcessQuery()] },
  play: async ({ canvas, args, userEvent }) => {
    for (const chip of ["Process: Sentinel purchase", "State: Active", "Waiting on: Sam Lee"]) {
      await expect(canvas.getByText(chip)).toBeVisible();
    }
    await userEvent.click(await canvas.findByRole("button", { name: "2 more filters" }));
    const more = await screen.findByRole("dialog", { name: "Filters" });
    // Once its opening has run.
    await waitFor(() => expect(within(more).getByText("Overdue")).toBeVisible());
    const stage = await within(more).findByRole("button", { name: "Stage is Sentinel review" });
    await expect(stage).toBeVisible();
    await userEvent.click(within(more).getByRole("button", { name: "Clear Stage" }));
    await expect(args.go).toHaveBeenLastCalledWith(
      {
        process_id: PROCESS_ID,
        final_state: "active",
        assignee_actor_id: people.sam.id,
        overdue: true,
      },
      undefined,
    );
    await userEvent.click(canvas.getByRole("button", { name: "Clear state" }));
    await expect(canvas.queryByText("State: Active")).toBeNull();
    await expect(canvas.getByRole("combobox", { name: "Filter" })).toHaveFocus();
    await userEvent.click(canvas.getByRole("button", { name: "Clear filters" }));
    await expect(args.go).toHaveBeenLastCalledWith({}, undefined);
    await expect(canvas.queryByText(/^Process:/)).toBeNull();
  },
};

const acme = recordRow(1, { object_id: partyObject.id, project_id: null, title: "Sentinel Acme" });
const globex = recordRow(2, {
  object_id: partyObject.id,
  project_id: null,
  title: "Sentinel Globex",
});

/**
 * Party offers the Organization's Parties by name; the one chosen is a chip that names it, which
 * the address and a View hold by its id.
 */
export const PartyFilter: Story = {
  name: "A party",
  globals: wide,
  parameters: {
    queries: [
      ...listQueries(),
      [objectList(PROJECT_ID).queryKey, page([objectRow(), partyObject])],
    ],
  },
  beforeEach: () => mockApi(pagedRecords([acme, globex]).routes),
  play: async ({ canvas, args, userEvent }) => {
    const trigger = await openFilter(canvas, userEvent);
    await userEvent.keyboard("Globex");
    await waitFor(() =>
      expect(screen.getByRole("option", { name: "Sentinel Globex" })).toBeVisible(),
    );
    await userEvent.keyboard("{Enter}");
    await expect(args.go).toHaveBeenLastCalledWith({ party_record_id: globex.id }, undefined);
    await expect(canvas.getByText("Party: Sentinel Globex")).toBeVisible();
    await waitFor(() => expect(trigger).toHaveFocus());
    await userEvent.click(canvas.getByRole("button", { name: "Clear party" }));
    await expect(args.go).toHaveBeenLastCalledWith({}, undefined);
  },
};

let release = () => {};

/** A story over them, at full width, with the Party object read and the records paged. */
const overManyParties = {
  globals: wide,
  parameters: {
    queries: [
      ...listQueries(),
      [objectList(PROJECT_ID).queryKey, page([objectRow(), partyObject])],
    ],
  },
  beforeEach: () => mockApi(pagedRecords(manyParties).routes),
};

/** Guard: typing finds a Party past the first page, added below the rows shown (F-01). */
export const TypingFindsAPartyPastTheFirstPage: Story = {
  name: "Typing finds a party past the first page",
  ...overManyParties,
  play: async ({ canvas, userEvent }) => {
    await openFilter(canvas, userEvent);
    await userEvent.keyboard("party 110");
    const found = await screen.findByRole("option", { name: "Sentinel party 110" });
    // Waited for: the layer fades in from transparent, which a check at once can catch.
    await waitFor(() => expect(found).toBeVisible());
  },
};

/** A Party found past the page keeps its name as a chip, in the draft name too (F-01, R2-H1). */
export const ChosenPartyPastThePageKeepsItsName: Story = {
  name: "A chosen party past the page keeps its name",
  ...overManyParties,
  args: { onWords: fn() },
  play: async ({ canvas, args, userEvent }) => {
    await openFilter(canvas, userEvent);
    await userEvent.keyboard("party 110");
    await screen.findByRole("option", { name: "Sentinel party 110" });
    await userEvent.keyboard("{Enter}");
    await expect(args.go).toHaveBeenLastCalledWith(
      { party_record_id: manyParties[109]?.id },
      undefined,
    );
    await expect(await canvas.findByText("Party: Sentinel party 110")).toBeVisible();
    await expect(args.onWords).toHaveBeenLastCalledWith(["Party Sentinel party 110"]);
    // Opened again, the search forgotten: named still, by the chosen record's own read.
    const trigger = await openFilter(canvas, userEvent);
    await screen.findAllByRole("option");
    await settled();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    await expect(canvas.getByText("Party: Sentinel party 110")).toBeVisible();
  },
};

/** The Advanced filter finds a Party by name too, though its value list holds no first page's cut. */
export const AdvancedFilterFindsAPartyByName: Story = {
  name: "The advanced filter finds a party by name",
  ...overManyParties,
  play: async ({ canvas, userEvent }) => {
    await openFilter(canvas, userEvent);
    await userEvent.keyboard("Advanced{Enter}");
    const dialog = within(await screen.findByRole("dialog", { name: "Advanced filter" }));
    await userEvent.click(dialog.getByRole("button", { name: "Add condition" }));
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "Field" }), "Party");
    await userEvent.type(
      await dialog.findByRole("searchbox", { name: "Find a value" }),
      "party 110",
    );
    await expect(await dialog.findByRole("checkbox", { name: "Sentinel party 110" })).toBeVisible();
  },
};

/** A Party past the page set by the address, with nothing cached: named by its own read. */
export const PartyPastThePageNamedFromTheAddress: Story = {
  name: "A party past the page named from the address",
  ...overManyParties,
  args: { search: { party_record_id: manyParties[109]?.id as string } },
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Party: Sentinel party 110")).toBeVisible();
    const trigger = await openFilter(canvas, userEvent);
    await screen.findByRole("option", { name: "Sentinel party 1" });
    await expect(canvas.getByText("Party: Sentinel party 110")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/** While a typed search is read, the menu says so; "no match" waits for the answer. */
export const MenuSaysSearchingNotNoMatch: Story = {
  name: "The menu says searching, not no match",
  ...overManyParties,
  beforeEach: () => {
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockApi([
      [
        /GET .*\/records\?.*q=/,
        async () => {
          await held;
          return json(200, { items: [], next_cursor: null, total: 0 });
        },
      ],
      ...pagedRecords(manyParties).routes,
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const trigger = await openFilter(canvas, userEvent);
    await userEvent.keyboard("zzzz");
    await expect(await screen.findByText("Searching")).toBeVisible();
    await expect(screen.queryByText("No filter matches")).toBeNull();
    release();
    await expect(await screen.findByText("No filter matches")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/** A search that fails says so, never that nothing matches. */
export const MenuSaysWhenSearchFails: Story = {
  name: "The menu says when a search fails",
  ...overManyParties,
  beforeEach: () =>
    mockApi([refused(/GET .*\/records\?.*q=/), ...pagedRecords(manyParties).routes]),
  play: async ({ canvas, userEvent }) => {
    const trigger = await openFilter(canvas, userEvent);
    await userEvent.keyboard("zzzz");
    await expect(
      await screen.findByText("Could not search", {}, { timeout: 20_000 }),
    ).toBeVisible();
    await expect(screen.queryByText("No filter matches")).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/** A chosen Party whose read failed is not called hidden. */
export const PartyNameNotLoaded: Story = {
  name: "A party's name not loaded",
  globals: wide,
  args: { search: { party_record_id: acme.id } },
  beforeEach: () => mockApi([refused(/POST .*\/records\/by-ids/)]),
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByText("Party: Name not loaded", {}, { timeout: 20_000 }),
    ).toBeVisible();
  },
};

/** Typing a field's name lists its values, each saying its path (F-06, Linear's "Status › Backlog"). */
export const TypingAFieldNameListsItsValues: Story = {
  name: "Typing a field's name lists its values",
  globals: wide,
  play: async ({ canvas, args, userEvent }) => {
    const trigger = await openFilter(canvas, userEvent);
    await userEvent.keyboard("sta");
    const active = await screen.findByRole("option", { name: "Active" });
    await expect(active).toHaveTextContent("State › Active");
    await expect(
      within(screen.getByRole("group", { name: "State" })).getByText("State"),
    ).toHaveClass("sr-only");
    await userEvent.keyboard("{Enter}");
    await expect(args.go).toHaveBeenLastCalledWith({ final_state: "active" }, undefined);
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/** Started's range, from a week of Insights or a View, in the Organization's zone. */
const inNewYork: NonNullable<Story["decorators"]> = [
  (Story) => (
    <QueryWhenContext
      value={{ at: new Date("2026-10-15T12:00:00Z"), timeZone: "America/New_York" }}
    >
      <Story />
    </QueryWhenContext>
  ),
];
const startedWeek = {
  started_from: "2026-10-05T04:00:00.000Z",
  started_until: "2026-10-12T04:00:00.000Z",
};

/** A start date is a condition's chip, each end in words, cleared on its own (web-16). */
export const StartedRangeChips: Story = {
  name: "Started's range as chips",
  globals: wide,
  args: { fields: [fieldOf("cases", "started")], search: startedWeek },
  decorators: inNewYork,
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole("button", { name: /^Started on or after 5 Oct/ })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Started before 12 Oct" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear Started" }));
    await expect(args.go).toHaveBeenLastCalledWith(
      { started_from: startedWeek.started_from },
      undefined,
    );
  },
};

/**
 * A View drafted from a week of Started is named by both its ends, as its chips say them; the
 * View's own stage is not what the filter adds (review S3).
 */
export const DraftNameSaysTheStartedWeek: Story = {
  name: "A draft's name says the week of Started",
  globals: wide,
  args: {
    fields: [fieldOf("cases", "started")],
    cleared: { stage_id: "review" },
    search: { stage_id: "review", ...startedWeek },
    onWords: fn(),
  },
  decorators: inNewYork,
  play: async ({ args }) => {
    await waitFor(() =>
      expect(args.onWords).toHaveBeenLastCalledWith([
        "Started on or after 5 Oct",
        "Started before 12 Oct",
      ]),
    );
  },
};

/** A party the address or a View sets is named from its record before the Filter menu opens. */
export const PartyNamed: Story = {
  name: "A party named before the menu opens",
  globals: wide,
  args: { search: { party_record_id: acme.id } },
  parameters: { queries: [...listQueries(), [recordOptions(acme.id).queryKey, { items: [acme] }]] },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Party: Sentinel Acme")).toBeVisible();
  },
};

/** A search is read a moment after the last key; "/" reaches it, and Escape clears it. */
export const Search: Story = {
  name: "A search",
  globals: wide,
  play: async ({ canvas, args, userEvent }) => {
    const field = canvas.getByRole("searchbox", { name: "Search cases" });
    await userEvent.keyboard("/");
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.keyboard("Northwind");
    await waitFor(() =>
      expect(args.go).toHaveBeenLastCalledWith({ q: "Northwind" }, { replace: false }),
    );
    await userEvent.keyboard("{Escape}");
    await expect(field).toHaveValue("");
    await expect(args.go).toHaveBeenLastCalledWith({}, undefined);
  },
};

/** A search typed over another replaces it in the history. */
export const SearchOverSearch: Story = {
  name: "A search typed over another",
  globals: wide,
  args: { search: { q: "Northwind", final_state: "active" } },
  play: async ({ canvas, args, userEvent }) => {
    const field = canvas.getByRole("searchbox", { name: "Search cases" });
    await expect(field).toHaveValue("Northwind");
    await userEvent.click(field);
    await userEvent.keyboard(" Ltd");
    await waitFor(() =>
      expect(args.go).toHaveBeenLastCalledWith(
        { q: "Northwind Ltd", final_state: "active" },
        { replace: true },
      ),
    );
  },
};

/**
 * Shift V shows the display options from the page, as Linear's does, with focus in them; Escape
 * hides them and returns focus to Display.
 */
export const ShiftV: Story = {
  name: "Shift V",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("{Shift>}V{/Shift}");
    const panel = await screen.findByRole("dialog", { name: "Display" });
    await waitFor(() => expect(panel).toBeVisible());
    await waitFor(() => expect(panel).toContainElement(document.activeElement as HTMLElement));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Display" })).toBeNull());
    await expect(canvas.getByRole("button", { name: /^Display ·/ })).toHaveAttribute(
      "aria-keyshortcuts",
      "Shift+V",
    );
  },
};

/** The reader's own display of a shared View they may make the default for everyone. */
const ownDisplay = {
  display: listDefaults,
  onChange: fn(),
  differs: true,
  onReset: fn(),
  defaultFor: { whom: "everyone who opens Sentinel open in Purchasing", shared: true },
  fields: [],
};

/**
 * The display is one popover, whose button says the order: each change is the reader's own, a dot
 * on the button says theirs differs, and Reset and Set default for everyone close it; the
 * default for everyone asks first, naming whom it changes, and closes its question once the server
 * agreed.
 */
export const Display: Story = {
  globals: wide,
  // The server agrees at once.
  args: { display: { ...ownDisplay, onSetDefault: fn((then: () => void) => then()) } },
  play: async ({ canvas, args, userEvent }) => {
    const button = canvas.getByRole("button", { name: /^Display · Last changed first/ });
    await expect(within(button).getByRole("img", { name: "Your own display" })).toBeVisible();
    await userEvent.click(button);
    const panel = within(await screen.findByRole("dialog"));
    await userEvent.selectOptions(
      panel.getByRole("combobox", { name: "Ordering" }),
      "Due soonest first",
    );
    await expect(args.display.onChange).toHaveBeenLastCalledWith({
      sort: "due",
      sort_attribute: undefined,
      direction: "asc",
    });
    await userEvent.selectOptions(panel.getByRole("combobox", { name: "Grouping" }), "Timeliness");
    await expect(args.display.onChange).toHaveBeenLastCalledWith({
      group: "timeliness",
      group_attribute: undefined,
    });
    await userEvent.click(panel.getByRole("button", { name: "Started" }));
    await expect(args.display.onChange).toHaveBeenLastCalledWith({
      columns: [...listDefaults.columns, "started"],
    });
    await userEvent.click(panel.getByRole("button", { name: "Set default for everyone" }));
    const asked = await screen.findByRole("alertdialog", {
      name: "Set this display as the default?",
    });
    await waitFor(() => expect(asked).toBeVisible());
    const confirm = within(asked);
    await expect(confirm.getByText(/everyone who opens Sentinel open in Purchasing/)).toBeVisible();
    await expect(confirm.getByText(/recorded in the audit log/)).toBeVisible();
    await expect(args.display.onSetDefault).not.toHaveBeenCalled();
    await userEvent.click(confirm.getByRole("button", { name: "Set as default" }));
    await expect(args.display.onSetDefault).toHaveBeenCalled();
    // The question closes once the server agreed.
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await userEvent.click(panel.getByRole("button", { name: "Reset" }));
    await expect(args.display.onReset).toHaveBeenCalled();
  },
};

/** Lets the story's Set default answer, refused. */
let refuseDefault = () => {};

/**
 * Set default for everyone waits for the server: the question says "Sending" while the write is
 * out, and a refusal inside it, which stays open; asked again, the old refusal is gone, as the
 * Insights pane's question does (quality web-9b, C). The story drives the state the list passes
 * by hand, so it proves the panel's wiring; the records list's "Set default refused" proves
 * `useSetDefault` itself through its `PATCH`.
 */
export const DisplaySetDefaultRefused: Story = {
  globals: wide,
  args: { display: ownDisplay },
  render: function Render(args) {
    const [state, setState] = useState<{ pending: boolean; error: Error | null }>({
      pending: false,
      error: null,
    });
    refuseDefault = () =>
      setState({
        pending: false,
        error: new ApiError(409, {
          error: { code: "conflict", message: VIEW_CHANGED, request_id: "req-1" },
        }),
      });
    return (
      <main className="flex flex-col">
        <FilterBar
          {...args}
          display={{
            ...args.display,
            onSetDefault: () => setState({ pending: true, error: null }),
            setDefaultState: { ...state, reset: () => setState({ pending: false, error: null }) },
          }}
        />
      </main>
    );
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Display · / }));
    const panel = within(await screen.findByRole("dialog"));
    const ask = () =>
      userEvent.click(panel.getByRole("button", { name: "Set default for everyone" }));
    await ask();
    await setDefaultRefused("display", userEvent, () => refuseDefault(), ask);
  },
};

/**
 * On a private View the default is the reader's alone, so its button says so, never "for
 * everyone" above a confirmation that it applies only to them (clarity critique, lists).
 */
export const DisplayPrivateView: Story = {
  name: "Display on a private view",
  globals: wide,
  args: {
    display: {
      display: listDefaults,
      onChange: fn(),
      differs: true,
      onReset: fn(),
      onSetDefault: fn((then: () => void) => then()),
      defaultFor: { whom: "you alone, since Sentinel mine is a private view", shared: false },
      fields: [],
    },
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: /^Display · / }));
    const panel = within(await screen.findByRole("dialog"));
    await expect(panel.queryByRole("button", { name: "Set default for everyone" })).toBeNull();
    await userEvent.click(panel.getByRole("button", { name: "Set as this view's default" }));
    const asked = await screen.findByRole("alertdialog");
    await waitFor(() => expect(asked).toBeVisible());
    await expect(within(asked).getByText(/you alone/)).toBeVisible();
  },
};

const amount: ListField = {
  key: "attribute:01a14000-0000-7000-8000-00000000a001",
  name: "Sentinel amount",
  kind: "number",
  many: false,
};
const category: ListField = {
  key: "attribute:01a14000-0000-7000-8000-00000000a002",
  name: "Sentinel category",
  kind: "choice",
  many: false,
  options: [
    { id: "equipment", label: "Sentinel equipment" },
    { id: "services", label: "Sentinel services" },
  ],
};

/**
 * An Attribute's condition: its operators, closed by what it holds, and its value; once applied, a
 * chip in three parts, which opens the editor again and clears on its own.
 */
export const AttributeCondition: Story = {
  name: "An attribute's condition",
  globals: wide,
  args: { fields: [amount, category] },
  play: async ({ canvas, args, userEvent }) => {
    const form = await openFieldEditor(canvas, userEvent, "Sentinel amount");
    await expect(
      [...form.getByRole("combobox", { name: "Operator" }).querySelectorAll("option")].map(
        (o) => o.textContent,
      ),
    ).toEqual(["is", "is not", "less than", "more than", "between", "is empty", "is not empty"]);
    await userEvent.selectOptions(form.getByRole("combobox", { name: "Operator" }), "more than");
    await userEvent.click(form.getByRole("button", { name: "Apply" }));
    await expect(form.getByRole("alert")).toHaveTextContent(
      "Sentinel amount more than needs a value.",
    );
    await userEvent.type(form.getByRole("spinbutton", { name: "Value" }), "10000");
    await userEvent.click(form.getByRole("button", { name: "Apply" }));
    const tree = { field: amount.key, op: "more_than", value: 10000 };
    await expect(args.go).toHaveBeenLastCalledWith(
      expect.objectContaining({ filter: tree }),
      undefined,
    );
    await expect(
      canvas.getByRole("button", { name: "Sentinel amount more than 10,000" }),
    ).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Clear Sentinel amount" }));
    await expect(args.go).toHaveBeenLastCalledWith({}, undefined);
  },
};

/** A closed set's values are found by typing them, as Linear's filter finds values; a second joins the first. */
export const ValueFirst: Story = {
  name: "A value found first",
  globals: wide,
  args: { fields: [amount, category] },
  play: async ({ canvas, args, userEvent }) => {
    const filter = canvas.getByRole("combobox", { name: "Filter" });
    for (const value of ["Sentinel equipment", "Sentinel services"]) {
      await userEvent.click(filter);
      const find = await within(document.body).findByRole("combobox", { name: "Filter by" });
      await waitFor(() => expect(find).toHaveFocus());
      await userEvent.keyboard(value);
      await waitFor(() => expect(screen.getByRole("option", { name: value })).toBeVisible());
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(filter).toHaveFocus());
    }
    await expect(args.go).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filter: { field: category.key, op: "any_of", value: ["equipment", "services"] },
      }),
      undefined,
    );
    await expect(
      canvas.getByRole("button", {
        name: "Sentinel category is any of Sentinel equipment or Sentinel services",
      }),
    ).toBeVisible();
  },
};

/**
 * The command palette offers each state and process as a filter, the one set marked current, and
 * Clear filters once one is set.
 */
export const FromThePalette: Story = {
  name: "From the command palette",
  globals: wide,
  decorators: [inPalette],
  play: async ({ args, userEvent }) => {
    await openPalette(userEvent);
    await userEvent.keyboard("state: active");
    await userEvent.click(await screen.findByRole("option", { name: "State: Active" }));
    await waitFor(() =>
      expect(args.go).toHaveBeenLastCalledWith({ final_state: "active" }, undefined),
    );
    await openPalette(userEvent);
    await expect(await screen.findByRole("option", { name: "State: Active" })).toHaveAttribute(
      "aria-current",
    );
    await userEvent.click(screen.getByRole("option", { name: "Clear filters" }));
    await waitFor(() => expect(args.go).toHaveBeenLastCalledWith({}, undefined));
  },
};

/**
 * At 390 px the search sits behind an icon and Filter opens the one Filter menu, the desktop's
 * groups, search and counts, as a sheet at the screen's foot (RL-17); each filter set is a chip
 * on a row of its own, and Display is its own control.
 */
export const PhoneFilter: Story = {
  tags: ["touch"],
  name: "The filter menu, phone",
  globals: { viewport: { value: "phone" } },
  args: { search: { final_state: "active", overdue: true } },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole("button", { name: "Search" })).toBeVisible();
    await expect(canvas.queryByRole("searchbox")).toBeNull();
    // Each filter set is its chip, cleared by its own control.
    await expect(canvas.getByRole("button", { name: "Clear overdue" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: /^Display/ })).toBeVisible();
    const open = canvas.getByRole("combobox", { name: /^Filter$/ });
    await expect(open.offsetHeight).toBe(44);
    await userEvent.click(open);
    const list = await screen.findByRole("listbox");
    // A sheet the screen's width at its foot.
    const sheet = list.closest("[data-slot=combobox-content]") as HTMLElement;
    // Once its opening has run.
    await waitFor(() => {
      const box = sheet.getBoundingClientRect();
      expect([box.left, box.width, Math.round(box.bottom)]).toEqual([
        0,
        window.innerWidth,
        window.innerHeight,
      ]);
    });
    await userEvent.keyboard("Approved");
    await userEvent.click(await screen.findByRole("option", { name: /^Approved/ }));
    await waitFor(() =>
      expect(args.go).toHaveBeenLastCalledWith(
        { final_state: "approved", overdue: true },
        undefined,
      ),
    );
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  },
};

/**
 * On a phone, chips past the screen's edge stay in the tab order: Tab reaches the last one's clear
 * and the row scrolls to show it, as the phone's other strips do (quality web-19, 6).
 */
export const PhoneChipsByKeyboard: Story = {
  name: "Chips past the edge by keyboard, phone",
  globals: { viewport: { value: "phone" } },
  args: {
    search: {
      process_id: PROCESS_ID,
      final_state: "active",
      assignee_actor_id: people.sam.id,
      following: true,
      overdue: true,
    },
  },
  play: async ({ canvas, userEvent }) => {
    const last = canvas.getByRole("button", { name: "Clear overdue" });
    const row = rowOf(last);
    // The row holds more than the screen shows.
    await waitFor(() => expect(row.scrollWidth).toBeGreaterThan(row.clientWidth));
    await waitFor(() => expect(last.closest("[inert]")).toBeNull());
    canvas.getByRole("combobox", { name: /^Filter$/ }).focus();
    for (let i = 0; i < 8 && document.activeElement !== last; i += 1) await userEvent.tab();
    await expect(last).toHaveFocus();
    await waitFor(() => {
      const box = row.getBoundingClientRect();
      const at = last.getBoundingClientRect();
      expect(at.left).toBeGreaterThanOrEqual(box.left - 1);
      expect(at.right).toBeLessThanOrEqual(box.right + 1);
    });
  },
};

/** Values asked about by each count, by field, as the stories' API answered them. */
const countedValues: Record<string, string[]> = {};

/**
 * Each value in the Filter menu with how many cases hold it, counted over the list's other
 * filters, as Linear's filter search says "Status › Backlog · 1 issue"; the field's own condition
 * is left out of its count.
 */
export const CountedValues: Story = {
  name: "Counted values",
  globals: wide,
  args: { search: { final_state: "active", overdue: true } },
  beforeEach: () => {
    mockApi([
      [
        /GET \/api\/v1\/projects\/[^/]+\/case-values\?/,
        (request) => {
          const query = new URL(request.url).searchParams;
          const field = query.get("field") as string;
          const values = query.getAll("values");
          countedValues[field] = [...query.keys()].filter((k) => k !== "values");
          return json(200, {
            field,
            items: values.map((value, i) => ({ value, count: i + 2 })),
            empty: 0,
            coverage: { counted: 9, as_of: null, time_zone: "UTC", note: "Counted." },
          });
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("combobox", { name: "Filter" }));
    await userEvent.keyboard("Active");
    await waitFor(() =>
      expect(screen.getByRole("option", { name: "Active" })).toHaveAccessibleDescription("2 cases"),
    );
    // The State count leaves out the list's own State, and keeps its other filters.
    await expect(countedValues.state).not.toContain("final_state");
    await expect(countedValues.state).toContain("overdue");
    await expect(countedValues.overdue).toContain("final_state");
  },
};

/**
 * Stage is a field of the Filter menu after State, its values the stages of the Project's
 * processes, each with its count; one chosen is a condition's chip (web-16).
 */
export const StageInTheFilterMenu: Story = {
  name: "Stage in the Filter menu",
  globals: wide,
  parameters: { queries: [...listQueries(), purchaseProcessQuery()] },
  beforeEach: () => {
    mockApi([
      [
        /GET \/api\/v1\/projects\/[^/]+\/case-values\?/,
        (request) => {
          const query = new URL(request.url).searchParams;
          return json(200, {
            field: query.get("field"),
            items: query.getAll("values").map((value) => ({ value, count: 3 })),
            empty: 0,
            coverage: { counted: 9, as_of: null, time_zone: "UTC", note: "Counted." },
          });
        },
      ],
    ]);
  },
  play: async ({ canvas, args, userEvent }) => {
    const trigger = await openFilter(canvas, userEvent);
    await userEvent.keyboard("rev");
    const review = await screen.findByRole("option", { name: "Sentinel review" });
    await expect(review).toHaveTextContent("Stage › Sentinel review");
    await waitFor(() => expect(review).toHaveAccessibleDescription("3 cases"));
    await userEvent.keyboard("{Enter}");
    await expect(args.go).toHaveBeenLastCalledWith({ stage_id: "review" }, undefined);
    await expect(
      await canvas.findByRole("button", { name: "Stage is Sentinel review" }),
    ).toBeVisible();
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/**
 * The open step and the milestone, from a View or a link, are condition chips named from the
 * process, each cleared on its own, and a draft's name says them (quality web-19, X1).
 */
export const OpenStepAndMilestoneChips: Story = {
  name: "Open step and milestone chips",
  globals: wide,
  args: { search: { requirement_id: "budget", milestone_id: "approved" }, onWords: fn() },
  parameters: { queries: [...listQueries(), purchaseProcessQuery()] },
  play: async ({ canvas, args, userEvent }) => {
    await expect(
      await canvas.findByRole("button", { name: "Open step is Sentinel budget review" }),
    ).toBeVisible();
    await expect(
      canvas.getByRole("button", { name: "Milestone is Sentinel approved" }),
    ).toBeVisible();
    await expect(canvas.queryByText("More filters in this view")).toBeNull();
    await waitFor(() =>
      expect(args.onWords).toHaveBeenLastCalledWith([
        "Open step is Sentinel budget review",
        "Milestone is Sentinel approved",
      ]),
    );
    await userEvent.click(canvas.getByRole("button", { name: "Clear Open step" }));
    await expect(args.go).toHaveBeenLastCalledWith({ milestone_id: "approved" }, undefined);
    await expect(canvas.getByRole("combobox", { name: "Filter" })).toHaveFocus();
  },
};

/** A View's own open step, once cleared, is a change of the View's filter: Clear filters shows. */
export const ClearingAViewsOpenStep: Story = {
  name: "Clearing a View's open step",
  globals: wide,
  args: { search: { requirement_id: "budget" }, cleared: { requirement_id: "budget" } },
  parameters: { queries: [...listQueries(), purchaseProcessQuery()] },
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole("button", { name: "Open step is Sentinel budget review" });
    await expect(canvas.queryByRole("button", { name: "Clear filters" })).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Clear Open step" }));
    await expect(canvas.getByRole("button", { name: "Clear filters" })).toBeVisible();
  },
};

/**
 * Open step is a field of the Filter menu after Stage, its values the steps of the Project's
 * processes, each with its count; one chosen is a condition's chip (quality web-19, X1).
 */
export const OpenStepInTheFilterMenu: Story = {
  name: "Open step in the Filter menu",
  globals: wide,
  parameters: { queries: [...listQueries(), purchaseProcessQuery()] },
  beforeEach: () => {
    mockApi([
      [
        /GET \/api\/v1\/projects\/[^/]+\/case-values\?/,
        (request) => {
          const query = new URL(request.url).searchParams;
          return json(200, {
            field: query.get("field"),
            items: query.getAll("values").map((value) => ({ value, count: 3 })),
            empty: 0,
            coverage: { counted: 9, as_of: null, time_zone: "UTC", note: "Counted." },
          });
        },
      ],
    ]);
  },
  play: async ({ canvas, args, userEvent }) => {
    const trigger = await openFilter(canvas, userEvent);
    await userEvent.keyboard("budg");
    const budget = await screen.findByRole("option", { name: "Sentinel budget review" });
    await expect(budget).toHaveTextContent("Open step › Sentinel budget review");
    await waitFor(() => expect(budget).toHaveAccessibleDescription("3 cases"));
    await userEvent.keyboard("{Enter}");
    await expect(args.go).toHaveBeenLastCalledWith({ requirement_id: "budget" }, undefined);
    await expect(
      await canvas.findByRole("button", { name: "Open step is Sentinel budget review" }),
    ).toBeVisible();
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/**
 * A bar of Insights pressed narrows the list as a chip of its own, named from its condition, an
 * icon saying where it came from (RL-11, review S3 and S7), cleared on its own.
 */
export const FromInsights: Story = {
  name: "Filtered from Insights",
  globals: wide,
  args: { search: { drill: { field: "state", op: "any_of", value: ["approved"] } } },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByText("State is Approved")).toBeVisible();
    await expect(canvas.getByText(", from Insights")).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Clear the insight's filter" }));
    await expect(args.go).toHaveBeenLastCalledWith({}, undefined);
  },
};

const titleField: ListField = fieldOf("cases", "title");
/** A title condition 300 characters long, wider than any row. */
const longTitle = (word: string) => ({
  field: "title",
  op: "contains" as const,
  value: `${word} `.repeat(300 / (word.length + 1) + 1).slice(0, 300),
});

/**
 * The bar as the page renders it, in a `<main>` `width` px wide, as beside the Insights pane; with
 * `next`, an "Add from outside" button below the bar sets the search to `next` of it, as Show in
 * the list does from the pane (quality web-19, review S2).
 */
const inMain = (
  width: number,
  next?: (search: CasesSearch) => CasesSearch,
): NonNullable<Story["render"]> =>
  function Render(args) {
    const [search, setSearch] = useState<CasesSearch>(args.search);
    return (
      <main className="flex flex-col" style={{ width }}>
        <FilterBar
          {...args}
          search={search}
          go={(next, options) => {
            args.go(next, options);
            setSearch(next);
          }}
        />
        {next && (
          <button type="button" onClick={() => setSearch(next(search))}>
            Add from outside
          </button>
        )}
      </main>
    );
  };

/** The chip row, which holds `inside`. */
const rowOf = (inside: Element) => inside.closest(".overflow-x-auto") as HTMLElement;

/**
 * The first chip in the row is wholly in view at scroll 0, its words cut before its clear, and in
 * the tab order, so the row always has a control in reach (axe: scrollable-region-focusable).
 */
async function firstChipInReach(
  canvas: ReturnType<typeof within>,
  userEvent: { tab: () => Promise<void> },
  clearName: string | RegExp,
  trigger: HTMLElement,
) {
  const clear = canvas.getByRole("button", { name: clearName });
  const row = rowOf(clear);
  await waitFor(() => expect(row.getBoundingClientRect().width).toBeGreaterThanOrEqual(112));
  row.scrollLeft = 0;
  await waitFor(() => {
    const box = row.getBoundingClientRect();
    const at = clear.getBoundingClientRect();
    expect(at.left).toBeGreaterThanOrEqual(box.left - 1);
    expect(at.right).toBeLessThanOrEqual(box.right + 1);
  });
  // The words are cut: the span that truncates holds more than it shows.
  const words = trigger.querySelector(".truncate") as HTMLElement;
  await expect(words.scrollWidth).toBeGreaterThan(words.clientWidth);
  await expect(clear.closest("[inert]")).toBeNull();
  canvas.getByRole("combobox", { name: "Filter" }).focus();
  for (let i = 0; i < 4 && document.activeElement !== clear; i += 1) await userEvent.tab();
  await expect(clear).toHaveFocus();
}

/** A title condition wider than the row: the chip is capped at the row's width, its words cut. */
export const FirstChipWiderThanTheRow: Story = {
  name: "First chip wider than the row",
  globals: wide,
  args: { fields: [titleField], search: { filter: longTitle("Sentinel") } },
  render: inMain(560),
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: /^Title contains Sentinel/ });
    await firstChipInReach(canvas, userEvent, "Clear Title", trigger);
    await expect(canvas.queryByRole("button", { name: /more filter/ })).toBeNull();
  },
};

/** A group of conditions first, wider than the row: its button gives way and cuts its words. */
export const FirstGroupWiderThanTheRow: Story = {
  name: "First group wider than the row",
  globals: wide,
  args: {
    fields: [titleField],
    search: { filter: { or: [longTitle("Sentinel"), longTitle("Pinecrest")] } },
  },
  render: inMain(560),
  play: async ({ canvas, userEvent }) => {
    const trigger = canvas.getByRole("button", { name: /^Any of 2 conditions/ });
    await firstChipInReach(canvas, userEvent, "Clear any of 2 conditions", trigger);
    await expect(canvas.queryByRole("button", { name: /more filter/ })).toBeNull();
  },
};

/**
 * Three flat filters in a narrow row, the second across its end: it is not drawn, so no sliver of
 * it shows, and "+2" counts it with the third; the row has no fade (quality web-19, 4).
 */
export const CutChipFoldsIntoMore: Story = {
  name: "A cut chip folds into +N",
  globals: wide,
  args: { search: { final_state: "active", overdue: true, following: true } },
  render: inMain(640),
  play: async ({ canvas }) => {
    const row = rowOf(canvas.getByRole("button", { name: "Clear state" }));
    // Not drawn, so found by its label: a hidden button has no accessible name.
    const second = row.querySelector('[aria-label="Clear following"]') as HTMLElement;
    const chip = second.parentElement as HTMLElement;
    // The second chip starts in view and ends past the row's end.
    await waitFor(() => {
      const end = row.getBoundingClientRect().right;
      const box = chip.getBoundingClientRect();
      expect(box.left).toBeLessThan(end - 1);
      expect(box.right).toBeGreaterThan(end + 1);
    });
    await waitFor(() => expect(getComputedStyle(chip).visibility).toBe("hidden"));
    await expect(canvas.getByRole("button", { name: "2 more filters" })).toBeVisible();
    await expect(row.className).not.toMatch(/mask/);
  },
};

/**
 * A first chip capped at the row's width and a second wholly past its end: the second is not drawn,
 * and "+1" opens it.
 */
export const WholeChipPastTheEnd: Story = {
  name: "A whole chip past the end",
  globals: wide,
  args: {
    fields: [titleField],
    search: { filter: { and: [longTitle("Sentinel"), longTitle("Pinecrest")] } },
  },
  render: inMain(560),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("button", { name: "1 more filter" })).toBeVisible();
    const first = canvas.getByRole("button", { name: "Clear Title" });
    await expect(first).toBeVisible();
    const second = rowOf(first).querySelectorAll('[aria-label="Clear Title"]')[1];
    await waitFor(() =>
      expect(
        getComputedStyle((second as HTMLElement).parentElement as HTMLElement).visibility,
      ).toBe("hidden"),
    );
  },
};

/** A `<main>` beside the pane whose chip row holds about two chips of `titleOf`. */
const BESIDE = 1150;
/** A title condition of `word`, a chip a little under half of the row `BESIDE` leaves. */
const titleOf = (word: string) => ({ field: "title", op: "contains" as const, value: word });
/** A search whose filter holds `parts`, joined. */
const filterOf = (...parts: QueryFilter[]): CasesSearch => ({ filter: { and: parts } });
/** The filter's parts of a search `filterOf` made, and `more` after them. */
const adding =
  (...more: QueryFilter[]) =>
  (search: CasesSearch): CasesSearch => ({
    ...search,
    filter: { and: [...((search.filter as { and: QueryFilter[] }).and ?? []), ...more] },
  });
const three = filterOf(titleOf("Alpha"), titleOf("Bravo"), titleOf("Charlie"));

/** The row's chips, the place of each, and which are drawn: neither inert nor out of its view. */
function rowState(canvasElement: HTMLElement) {
  const row = canvasElement.querySelector(".overflow-x-auto") as HTMLElement;
  const box = row.getBoundingClientRect();
  const chips = [...row.children] as HTMLElement[];
  const drawn = chips.filter((c) => !c.hasAttribute("inert"));
  return { row, box, chips, drawn };
}

/**
 * Each of `chips` is whole within the row, in the tab order, and so is every drawn chip: none is
 * cut at the row's start or its end; "+N" counts every chip not drawn.
 */
async function wholeInTheRow(
  canvasElement: HTMLElement,
  chips: (r: HTMLElement[]) => HTMLElement[],
) {
  await waitFor(() => {
    const { box, chips: all, drawn } = rowState(canvasElement);
    for (const chip of chips(all)) {
      const clear = chip.querySelector('[aria-label^="Clear"]') as HTMLElement;
      const at = clear.getBoundingClientRect();
      expect(at.left).toBeGreaterThanOrEqual(box.left - 1);
      expect(at.right).toBeLessThanOrEqual(box.right + 1);
      expect(clear.closest("[inert]")).toBeNull();
    }
    for (const chip of drawn) {
      const at = chip.getBoundingClientRect();
      expect(at.left).toBeGreaterThanOrEqual(box.left - 1);
      expect(at.right).toBeLessThanOrEqual(box.right + 1);
    }
    const folded = all.length - drawn.length;
    expect(folded).toBeGreaterThan(0);
    expect(
      within(canvasElement).getByRole("button", {
        name: `${folded} more ${folded === 1 ? "filter" : "filters"}`,
      }),
    ).toBeVisible();
  });
}

/** Three title chips in the row `BESIDE` leaves, and two more added from outside. */
const twoAdded = {
  globals: wide,
  args: { fields: [titleField], search: three },
  render: inMain(BESIDE, adding(titleOf("Delta"), titleOf("Echo"))),
} satisfies Story;

/**
 * Chips added from outside the bar to a full row come into view whole, the row starting on a
 * whole chip and the older ones folding into "+N" first (quality web-19, 7).
 */
export const AddedChipsComeIntoView: Story = {
  name: "Added chips come into view",
  globals: wide,
  args: { fields: [titleField], search: three },
  render: inMain(BESIDE, adding(titleOf("Delta"), titleOf("Echo"))),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await waitFor(() => expect(rowState(canvasElement).drawn.length).toBeLessThan(3));
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await expect(rowState(canvasElement).chips).toHaveLength(5);
    await wholeInTheRow(canvasElement, (chips) => chips.slice(3));
  },
};

/** The purchase process as `get-process` answers it, for a read the story holds. */
const [, purchaseProcess] = purchaseProcessQuery();
let nameArrive = () => {};
let names: Promise<void> = Promise.resolve();

/**
 * A chip added whose name arrives after it is drawn widens then, and still shows whole: the row
 * brings it in again as the name lands (quality web-19, 7, review M3). An open step, named by its
 * id until the process is read, which the bar reads only once a chip names one; the directory
 * cannot arrive late, since the bar waits for it.
 */
export const AddedChipsComeIntoViewAsNamesArrive: Story = {
  name: "Added chips come into view as their names arrive",
  globals: wide,
  args: { fields: [titleField], search: three },
  beforeEach: () => {
    names = new Promise((resolve) => {
      nameArrive = resolve;
    });
    mockApi([
      [
        /GET .*\/processes\/[^/?]+$/,
        async () => {
          await names;
          return json(200, purchaseProcess);
        },
      ],
    ]);
  },
  render: inMain(BESIDE, adding({ field: "open_requirement", op: "any_of", value: ["budget"] })),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await waitFor(() => expect(rowState(canvasElement).drawn.length).toBeLessThan(3));
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await wholeInTheRow(canvasElement, (chips) => chips.slice(3));
    nameArrive();
    await expect(
      await canvas.findByRole("button", { name: "Open step is Sentinel budget review" }),
    ).toBeVisible();
    await wholeInTheRow(canvasElement, (chips) => chips.slice(3));
  },
};

/** One chip added, wider than the row: it starts the row, capped, its clear in reach. */
export const AddedChipsWiderThanTheRow: Story = {
  name: "Added chip wider than the row",
  globals: wide,
  args: { fields: [titleField], search: three },
  render: inMain(BESIDE, adding(longTitle("Delta"))),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await expect(rowState(canvasElement).chips).toHaveLength(4);
    await wholeInTheRow(canvasElement, (chips) => chips.slice(3));
    await waitFor(() =>
      expect(rowState(canvasElement).drawn).toEqual(rowState(canvasElement).chips.slice(3)),
    );
  },
};

/**
 * The last chip added cleared: the row starts on a whole chip, with no gap where a chip it cut
 * was hidden, and "+N" counts the rest (quality web-19, 7, review M2).
 */
export const ClearingAnAddedChipLeavesNoGap: Story = {
  name: "Clearing an added chip leaves no gap",
  globals: wide,
  args: { fields: [titleField], search: three },
  render: inMain(BESIDE, adding(titleOf("Delta"), titleOf("Echo"))),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await wholeInTheRow(canvasElement, (chips) => chips.slice(3));
    const last = rowState(canvasElement).chips[4] as HTMLElement;
    await userEvent.click(last.querySelector('[aria-label^="Clear"]') as HTMLElement);
    await expect(rowState(canvasElement).chips).toHaveLength(4);
    await wholeInTheRow(canvasElement, () => []);
    const { row, box, drawn } = rowState(canvasElement);
    await expect((drawn[0] as HTMLElement).getBoundingClientRect().left).toBeLessThanOrEqual(
      box.left + 1,
    );
    // Cleared from the row, so the row stays near where the reader pressed, not at its start.
    await expect(row.scrollLeft).toBeGreaterThan(0);
  },
};

/** Once the row holds `count` chips, it shows from its start, its first chip drawn. */
async function fromItsStart(canvasElement: HTMLElement, count: number) {
  await expect(rowState(canvasElement).chips).toHaveLength(count);
  await waitFor(() => {
    const { row, chips } = rowState(canvasElement);
    expect(row.scrollLeft).toBe(0);
    expect(chips[0]).not.toHaveAttribute("inert");
  });
}

/**
 * The row widening while the chips just added are held, as when the Insights pane closes after
 * Show in the list: the row still starts on a whole chip and shows more of the older ones, and
 * once every chip fits it starts at 0 with no space after its last (quality web-19, 7, review M1).
 */
export const AddedChipsStayWholeAsTheRowWidens: Story = {
  ...twoAdded,
  name: "Added chips stay whole as the row widens",
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await wholeInTheRow(canvasElement, (chips) => chips.slice(3));
    const main = canvasElement.querySelector("main") as HTMLElement;
    main.style.width = `${BESIDE + 200}px`;
    await waitFor(() => {
      const { box, drawn } = rowState(canvasElement);
      const first = (drawn[0] as HTMLElement).getBoundingClientRect();
      expect(Math.abs(first.left - box.left)).toBeLessThanOrEqual(1);
    });
    await wholeInTheRow(canvasElement, (chips) => chips.slice(3));
    main.style.width = "2400px";
    await waitFor(() => {
      const { row, chips } = rowState(canvasElement);
      expect(row.scrollLeft).toBe(0);
      expect(chips.filter((chip) => chip.style.marginInlineEnd)).toEqual([]);
    });
  },
};

/** "+N" follows the row's last drawn chip by the toolbar's own gap, with no room left between. */
async function moreFollowsTheLastChip(canvasElement: HTMLElement) {
  await waitFor(() => {
    const { row, drawn } = rowState(canvasElement);
    const more = within(canvasElement).getByRole("button", { name: /^\d+ more filters?$/ });
    const gap = Number.parseFloat(getComputedStyle(row.parentElement as HTMLElement).columnGap);
    const last = (drawn[drawn.length - 1] as HTMLElement).getBoundingClientRect().right;
    expect(Math.abs(more.getBoundingClientRect().left - last - gap)).toBeLessThanOrEqual(1);
  });
}

/**
 * "+N" right after the last whole chip, as Mercury's, Attio's and GitHub's, with no room where a
 * hidden chip is not drawn: from the row's start, from a later chip once chips are added, and as
 * the row widens and lets another chip in (quality web-19, 4).
 */
export const MoreFollowsTheLastWholeChip: Story = {
  ...twoAdded,
  name: "+N follows the last whole chip",
  play: async ({ canvas, canvasElement, userEvent }) => {
    await waitFor(() => expect(rowState(canvasElement).drawn.length).toBeLessThan(3));
    await moreFollowsTheLastChip(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await wholeInTheRow(canvasElement, (chips) => chips.slice(3));
    await expect(rowState(canvasElement).row.scrollLeft).toBeGreaterThan(0);
    await moreFollowsTheLastChip(canvasElement);
    const drawn = rowState(canvasElement).drawn.length;
    const main = canvasElement.querySelector("main") as HTMLElement;
    main.style.width = `${BESIDE + 200}px`;
    await waitFor(() => expect(rowState(canvasElement).drawn.length).toBeGreaterThan(drawn));
    await moreFollowsTheLastChip(canvasElement);
  },
};

/** Five title chips, more than the row `BESIDE` leaves holds. */
const five = filterOf(...["Alpha", "Bravo", "Charlie", "Delta", "Echo"].map(titleOf));

/**
 * Clear filters, pressed outside the row after chips were added, shows the row from its start:
 * the View's first chip drawn, not its tail (quality web-19, 7, review M2).
 */
export const ClearFiltersShowsTheRowFromItsStart: Story = {
  name: "Clear filters shows the row from its start",
  globals: wide,
  args: { fields: [titleField], search: five, cleared: five },
  render: inMain(BESIDE, adding(titleOf("Foxtrot"), titleOf("Golf"))),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await wholeInTheRow(canvasElement, (chips) => chips.slice(5));
    await userEvent.click(canvas.getByRole("button", { name: "Clear filters" }));
    await fromItsStart(canvasElement, 5);
  },
};

/**
 * Clear filters reached by Tab through the row's chips and pressed with Enter also shows the row
 * from its start: the keys that passed through the row do not count as working in it (quality
 * web-19, 7, re-check R1).
 */
export const ClearFiltersByKeyboardShowsTheRowFromItsStart: Story = {
  ...ClearFiltersShowsTheRowFromItsStart,
  name: "Clear filters by keyboard shows the row from its start",
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await wholeInTheRow(canvasElement, (chips) => chips.slice(5));
    const clear = canvas.getByRole("button", { name: "Clear filters" });
    canvas.getByRole("combobox", { name: "Filter" }).focus();
    for (let i = 0; i < 12 && document.activeElement !== clear; i += 1) await userEvent.tab();
    await expect(clear).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await fromItsStart(canvasElement, 5);
  },
};

/**
 * A chip edited in its own editor, opened from the row, is a change made in the row: the row stays
 * near the chip, starting on a whole one, not at its start (quality web-19, 7, re-check R1).
 */
export const EditingAChipKeepsTheRowNearIt: Story = {
  ...twoAdded,
  name: "Editing a chip keeps the row near it",
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await wholeInTheRow(canvasElement, (chips) => chips.slice(3));
    await userEvent.click(canvas.getByRole("button", { name: /^Title contains Echo/ }));
    const editor = await screen.findByRole("dialog", { name: "Filter by Title" });
    await userEvent.type(within(editor).getByRole("textbox"), "s{Enter}");
    await waitFor(() =>
      expect(rowState(canvasElement).chips[4]).toHaveTextContent("Title contains Echos"),
    );
    await wholeInTheRow(canvasElement, () => []);
    await expect(rowState(canvasElement).row.scrollLeft).toBeGreaterThan(0);
  },
};

/**
 * On a phone a chip's editor is a sheet, and it too is the row's: an edit applied there leaves the
 * row near the chip, not at its start (quality web-19, 7, re-check 2 R3).
 */
export const EditingAChipKeepsTheRowNearItOnAPhone: Story = {
  ...twoAdded,
  name: "Editing a chip keeps the row near it, phone",
  globals: { viewport: { value: "phone" } },
  render: inMain(390, adding(titleOf("Delta"), titleOf("Echo"))),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    const { row } = rowState(canvasElement);
    await waitFor(() => expect(row.scrollLeft).toBeGreaterThan(0));
    const trigger = canvas.getByRole("button", { name: /^Title contains Echo/ });
    await userEvent.click(trigger);
    const editor = await screen.findByRole("dialog", { name: "Filter by Title" });
    await userEvent.type(within(editor).getByRole("textbox"), "s");
    await userEvent.click(within(editor).getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(rowState(canvasElement).chips[4]).toHaveTextContent("Title contains Echos"),
    );
    await expect(row.scrollLeft).toBeGreaterThan(0);
  },
};

/**
 * Another View, whose chips share the first with the one before, shows the row from its start:
 * the View's first chip drawn, nothing moved for the chips it adds (quality web-19, 7, review M1).
 */
export const ChangingTheViewShowsTheRowFromItsStart: Story = {
  name: "Changing the View shows the row from its start",
  globals: wide,
  args: { fields: [titleField], search: { view: "first", final_state: "active", ...three } },
  render: inMain(BESIDE, () => ({
    view: "second",
    final_state: "active",
    ...filterOf(longTitle("Delta"), longTitle("Echo"), longTitle("Foxtrot"), longTitle("Golf")),
  })),
  play: async ({ canvas, canvasElement, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add from outside" }));
    await fromItsStart(canvasElement, 5);
    await expect(rowState(canvasElement).chips[0]).toHaveTextContent("State: Active");
    await expect(canvas.getByRole("button", { name: "Clear state" })).toBeVisible();
  },
};

/** A list arrived at with more chips than the row holds shows the row from its start. */
export const ArrivingShowsTheRowFromItsStart: Story = {
  name: "Arriving shows the row from its start",
  globals: wide,
  args: { fields: [titleField], search: five },
  render: inMain(BESIDE),
  play: async ({ canvas, canvasElement }) => {
    await expect(await canvas.findByRole("button", { name: /more filters/ })).toBeVisible();
    await expect(rowState(canvasElement).row.scrollLeft).toBe(0);
    await expect(rowState(canvasElement).chips[0]).not.toHaveAttribute("inert");
  },
};

/** The tooltip shown, if any. */
const tipShown = () => document.querySelector('[data-slot="tooltip-content"]');

/**
 * A chip whose words are cut shows them whole in a tooltip on hover and on keyboard focus of its
 * clear, never over its open editor (quality web-19, 5).
 */
export const CutChipNamesItsWords: Story = {
  name: "A cut chip names its words",
  globals: wide,
  args: { fields: [titleField], search: { filter: longTitle("Sentinel") } },
  render: inMain(560),
  play: async ({ canvas, userEvent }) => {
    const words = `Title contains ${longTitle("Sentinel").value}`;
    const trigger = canvas.getByRole("button", { name: /^Title contains Sentinel/ });
    await userEvent.hover(trigger);
    await waitFor(() => expect(tipShown()).toHaveTextContent(words));
    await userEvent.unhover(trigger);
    await waitFor(() => expect(tipShown()).toBeNull());
    // By the keyboard, on its clear.
    const clear = canvas.getByRole("button", { name: "Clear Title" });
    canvas.getByRole("combobox", { name: "Filter" }).focus();
    for (let i = 0; i < 4 && document.activeElement !== clear; i += 1) await userEvent.tab();
    await expect(clear).toHaveFocus();
    await waitFor(() => expect(tipShown()).toHaveTextContent(words));
    // With its editor open, the pointer over the chip shows none over the editor.
    await userEvent.click(trigger);
    await screen.findByRole("dialog", { name: "Filter by Title" });
    await userEvent.unhover(trigger);
    await userEvent.hover(trigger);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await expect(tipShown()).toBeNull();
  },
};

/**
 * A tap as a touch screen makes it on `element`: the pointer events of a touch, then the mouse
 * events the browser adds for it, at its middle.
 */
function tap(element: Element) {
  const box = element.getBoundingClientRect();
  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: box.left + box.width / 2,
    clientY: box.top + box.height / 2,
  };
  const touch = { ...at, pointerType: "touch", pointerId: 2, isPrimary: true };
  for (const type of ["pointerover", "pointerenter", "pointerdown", "pointerup"])
    element.dispatchEvent(new PointerEvent(type, { ...touch, bubbles: !type.endsWith("enter") }));
  element.dispatchEvent(new PointerEvent("pointerout", touch));
  element.dispatchEvent(new PointerEvent("pointerleave", { ...touch, bubbles: false }));
  for (const type of ["mouseover", "mousemove", "mousedown", "mouseup", "click"])
    element.dispatchEvent(new MouseEvent(type, at));
}

/**
 * On a touch screen a cut chip shows no tooltip: a tap on it opens its editor, which shows its
 * words, and tapping away leaves none (quality web-19, 5, review S3).
 */
export const CutChipShowsNoTipOnTouch: Story = {
  name: "A cut chip shows no tooltip on touch",
  tags: ["touch"],
  globals: { viewport: { value: "tablet" } },
  args: { fields: [titleField], search: { filter: longTitle("Sentinel") } },
  render: inMain(560),
  play: async ({ canvas, userEvent }) => {
    const trigger = await canvas.findByRole("button", { name: /^Title contains Sentinel/ });
    tap(trigger);
    await screen.findByRole("dialog", { name: "Filter by Title" });
    await new Promise((resolve) => setTimeout(resolve, 600));
    await expect(tipShown()).toBeNull();
    tap(document.body);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await expect(tipShown()).toBeNull();
    // Tab reaching the chip later still names its words, on the first key (re-check R2).
    canvas.getByRole("combobox", { name: "Filter" }).focus();
    for (let i = 0; i < 4 && document.activeElement !== trigger; i += 1) await userEvent.tab();
    await expect(trigger).toHaveFocus();
    await waitFor(() => expect(tipShown()).not.toBeNull());
  },
};

/** A chip whose words show whole has no tooltip. */
export const WholeChipHasNoTip: Story = {
  name: "A whole chip has no tooltip",
  globals: wide,
  args: { search: { overdue: true } },
  play: async ({ canvas, userEvent }) => {
    await userEvent.hover(canvas.getByText("Overdue"));
    await new Promise((resolve) => setTimeout(resolve, 600));
    await expect(tipShown()).toBeNull();
  },
};
