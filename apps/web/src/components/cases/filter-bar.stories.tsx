import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import type { CasesSearch } from "@/lib/case-list";
import { objectList, recordOptions, records } from "@/lib/tables";
import {
  inPalette,
  listQueries,
  objectRow,
  openPalette,
  PROCESS_ID,
  PROJECT_ID,
  page,
  partyObject,
  people,
  recordRow,
} from "@/testing/stories";
import { FilterBar } from "./filter-bar";

const meta = {
  title: "Cases/Filter bar",
  component: FilterBar,
  parameters: { layout: "fullscreen", queries: listQueries() },
  args: { projectId: PROJECT_ID, search: {}, go: fn() },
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

const wide = { viewport: { value: "wide" } };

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
    const trigger = canvas.getByRole("combobox", { name: "Filter" });
    await userEvent.click(trigger);
    const find = await within(document.body).findByRole("combobox", { name: "Filter by" });
    await waitFor(() => expect(find).toHaveFocus());
    await userEvent.keyboard("Sam");
    await waitFor(() => expect(screen.getByRole("option", { name: "Sam Lee" })).toBeVisible());
    await waitFor(() =>
      expect([...document.querySelectorAll("[role=option]")].map((o) => o.textContent)).toEqual([
        "Sam Lee",
      ]),
    );
    await userEvent.keyboard("{Enter}");
    await expect(args.go).toHaveBeenLastCalledWith({ assignee_actor_id: people.sam.id }, undefined);
    await expect(canvas.getByText("Waiting on: Sam Lee")).toBeVisible();
    await waitFor(() => expect(trigger).toHaveFocus());
  },
};

/** Each set filter is a chip that clears on its own; a View's own filter is named, not edited. */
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
  play: async ({ canvas, args, userEvent }) => {
    for (const chip of [
      "Process: Sentinel purchase",
      "State: Active",
      "Waiting on: Sam Lee",
      "Overdue",
      "More filters in this view",
    ]) {
      await expect(canvas.getByText(chip)).toBeVisible();
    }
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
      [
        records.listOptions({ object_id: partyObject.id, limit: 200 }).queryKey,
        page([acme, globex]),
      ],
    ],
  },
  play: async ({ canvas, args, userEvent }) => {
    const trigger = canvas.getByRole("combobox", { name: "Filter" });
    await userEvent.click(trigger);
    const find = await within(document.body).findByRole("combobox", { name: "Filter by" });
    await waitFor(() => expect(find).toHaveFocus());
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

/** The order and the grouping share one menu, whose button says the order. */
export const Display: Story = {
  globals: wide,
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Display · Last changed first" }));
    const menu = within(await screen.findByRole("menu"));
    await userEvent.click(menu.getByRole("menuitemradio", { name: "Started, oldest first" }));
    await expect(args.go).toHaveBeenLastCalledWith(
      { sort: "created", direction: "asc" },
      undefined,
    );
    // A radio item leaves the menu open.
    await userEvent.click(menu.getByRole("menuitemradio", { name: "By process" }));
    await expect(args.go).toHaveBeenLastCalledWith(
      { sort: "created", direction: "asc", group: "process" },
      undefined,
    );
    await expect(
      canvas.getByRole("button", { name: "Display · Started, oldest first" }),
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
 * At 390 px the search sits behind an icon and the filters open in a sheet, a select each, with
 * how many are set on the button.
 */
export const FilterSheet: Story = {
  name: "The filter sheet, phone",
  globals: { viewport: { value: "phone" } },
  args: { search: { final_state: "active", overdue: true } },
  play: async ({ canvas, args, userEvent }) => {
    await expect(canvas.getByRole("button", { name: "Search" })).toBeVisible();
    await expect(canvas.queryByRole("searchbox")).toBeNull();
    const open = canvas.getByRole("button", { name: "Filter 2" });
    await expect(open.offsetHeight).toBe(44);
    await userEvent.click(open);
    const sheet = within(await screen.findByRole("dialog"));
    await expect(sheet.getByRole("combobox", { name: "State" })).toHaveDisplayValue("Active");
    await userEvent.selectOptions(sheet.getByRole("combobox", { name: "Waiting on" }), "Me");
    await expect(args.go).toHaveBeenLastCalledWith(
      { final_state: "active", overdue: true, assignee_actor_id: "me" },
      undefined,
    );
    await expect(document.querySelector("[role=dialog]")).toHaveAttribute("data-open");
    await expect(sheet.getByRole("combobox", { name: "Order" })).toHaveValue("Last changed first");
    await userEvent.selectOptions(sheet.getByRole("combobox", { name: "State" }), "Any");
    await expect(args.go).toHaveBeenLastCalledWith(
      { overdue: true, assignee_actor_id: "me" },
      undefined,
    );
    await userEvent.selectOptions(sheet.getByRole("combobox", { name: "Grouping" }), "By state");
    await expect(args.go).toHaveBeenLastCalledWith(
      { overdue: true, assignee_actor_id: "me", group: "final_state" },
      undefined,
    );
    await userEvent.click(sheet.getByRole("button", { name: "Clear filters" }));
    await expect(args.go).toHaveBeenLastCalledWith({ group: "final_state" }, undefined);
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);

    // "/" pressed on a control in the sheet is not the list's: focus stays in the sheet, and the
    // search stays behind its icon.
    const done = sheet.getByRole("button", { name: "Done" });
    done.focus();
    await userEvent.keyboard("/");
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await expect(done).toHaveFocus();
    await userEvent.click(done);
    await waitFor(() => expect(document.querySelector("[role=dialog]")).toBeNull());
    await expect(canvas.getByRole("button", { name: "Search" })).toBeVisible();
    await expect(canvas.queryByRole("searchbox")).toBeNull();
  },
};
