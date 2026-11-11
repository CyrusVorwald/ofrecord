import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { apple } from "@/lib/platform";
import type { ListField } from "@/lib/query-fields";
import { caseQueries, phone, settled, wide } from "@/testing/stories";
import { AdvancedFilter } from "./advanced-filter";

const amount: ListField = {
  key: "attribute:amount",
  name: "Sentinel amount",
  kind: "number",
  many: false,
};
const state: ListField = {
  key: "state",
  name: "State",
  kind: "choice",
  many: false,
  options: [
    { id: "active", label: "Active" },
    { id: "rejected", label: "Rejected" },
  ],
};

const meta = {
  title: "Filters/Advanced filter",
  component: AdvancedFilter,
  parameters: { queries: caseQueries() },
  globals: wide,
  args: {
    open: true,
    tree: {
      and: [
        { field: "attribute:amount", op: "more_than", value: 10000 },
        {
          or: [
            { field: "state", op: "any_of", value: ["active"] },
            { field: "attribute:amount", op: "less_than", value: 100 },
          ],
        },
      ],
    },
    fields: [amount, state],
    onApply: fn(),
    onOpenChange: fn(),
  },
} satisfies Meta<typeof AdvancedFilter>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The dialog, once it has opened. */
async function dialog() {
  const shown = await screen.findByRole("dialog", { name: "Advanced filter" });
  await waitFor(() => expect(shown).toBeVisible());
  return within(shown);
}

/** The whole filter as groups of rows: Where, then each row's joiner, a nested group boxed. */
export const Groups: Story = {
  play: async ({ args, userEvent }) => {
    const d = await dialog();
    await expect(d.getAllByText("Where")).toHaveLength(2);
    await expect(d.getByRole("group", { name: "Group" })).toBeVisible();
    const modes = d.getAllByRole("combobox", { name: /matching/ });
    await expect(modes.map((m) => (m as HTMLSelectElement).value)).toEqual(["and", "or"]);
    // None of these: the group is NOT of any of its rows.
    await userEvent.selectOptions(modes[1] as HTMLElement, "none");
    await userEvent.click(d.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenCalledWith({
      and: [
        { field: "attribute:amount", op: "more_than", value: 10000 },
        {
          not: {
            or: [
              { field: "state", op: "any_of", value: ["active"] },
              { field: "attribute:amount", op: "less_than", value: 100 },
            ],
          },
        },
      ],
    });
  },
};

/**
 * A row's handle takes the keys: Alt with an arrow moves it, Mod D duplicates it, Delete removes
 * it; Mod Enter applies.
 */
export const Keys: Story = {
  play: async ({ args, userEvent }) => {
    const d = await dialog();
    const handle = d.getByRole("button", { name: "Condition 1 of 2" });
    await expect(d.getByRole("button", { name: "Condition 1 of 2 in the group" })).toBeVisible();
    handle.focus();
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    await waitFor(() => expect(d.getByRole("button", { name: "Condition 2 of 2" })).toHaveFocus());
    await expect(d.getByRole("button", { name: "Group 1 of 2" })).toBeInTheDocument();
    // The move alone: the row's menu does not open over it as well.
    await settled();
    await expect(screen.queryByRole("menu")).toBeNull();
    await expect(d.getByRole("button", { name: "Condition 2 of 2" })).toHaveFocus();
    d.getByRole("button", { name: "Condition 2 of 2" }).focus();
    // ⌘D on a Mac, Ctrl D elsewhere; ⌃D on a Mac does nothing here, as the key registry reads it.
    await userEvent.keyboard(apple ? "{Control>}d{/Control}" : "{Meta>}d{/Meta}");
    await expect(d.queryByRole("button", { name: "Condition 3 of 3" })).toBeNull();
    await userEvent.keyboard(apple ? "{Meta>}d{/Meta}" : "{Control>}d{/Control}");
    await waitFor(() =>
      expect(d.getByRole("button", { name: "Condition 3 of 3" })).toBeInTheDocument(),
    );
    d.getByRole("button", { name: "Condition 3 of 3" }).focus();
    await userEvent.keyboard("{Delete}");
    await waitFor(() =>
      expect(d.queryByRole("button", { name: "Condition 3 of 3" })).not.toBeInTheDocument(),
    );
    // Focus moves to the removed row's neighbour, still in the form.
    await waitFor(() => expect(d.getByRole("button", { name: "Condition 2 of 2" })).toHaveFocus());
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect(args.onApply).toHaveBeenCalledWith({
      and: [
        {
          or: [
            { field: "state", op: "any_of", value: ["active"] },
            { field: "attribute:amount", op: "less_than", value: 100 },
          ],
        },
        { field: "attribute:amount", op: "more_than", value: 10000 },
      ],
    });
  },
};

/**
 * A row as deep as a filter nests announces only the keys it takes: no Mod G, which would nest it
 * deeper, and Backspace beside Delete, which both remove it (quality web-10, f-28).
 */
export const RowThatCannotNestDoesNotOfferModG: Story = {
  args: {
    tree: {
      and: [
        { field: "attribute:amount", op: "more_than", value: 10000 },
        {
          or: [
            { field: "state", op: "any_of", value: ["active"] },
            {
              and: [
                { field: "attribute:amount", op: "less_than", value: 100 },
                { field: "state", op: "any_of", value: ["rejected"] },
              ],
            },
          ],
        },
      ],
    },
  },
  play: async ({ args, userEvent }) => {
    const d = await dialog();
    const rows = d.getAllByRole("button", { name: "Condition 1 of 2 in the group" });
    const [shallow, deepest] = [rows[0] as HTMLElement, rows.at(-1) as HTMLElement];
    const keys = (handle: HTMLElement) => handle.getAttribute("aria-keyshortcuts")?.split(" ");
    await expect(keys(shallow)).toEqual(expect.arrayContaining(["Backspace"]));
    await expect(keys(shallow)?.some((k) => /^(Control|Meta)\+G$/.test(k))).toBe(true);
    await expect(keys(deepest)).toEqual(expect.arrayContaining(["Delete", "Backspace"]));
    await expect(keys(deepest)?.some((k) => /^(Control|Meta)\+G$/.test(k))).toBe(false);
    // Backspace removes it.
    deepest.focus();
    await userEvent.keyboard("{Backspace}");
    await waitFor(() =>
      expect(d.getAllByRole("button", { name: /in the group$/ })).toHaveLength(3),
    );
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await expect(args.onApply).toHaveBeenCalledWith({
      and: [
        { field: "attribute:amount", op: "more_than", value: 10000 },
        {
          or: [
            { field: "state", op: "any_of", value: ["active"] },
            { field: "state", op: "any_of", value: ["rejected"] },
          ],
        },
      ],
    });
  },
};

/** A group added and a condition left without a value: refused in the server's own sentence. */
export const Refused: Story = {
  args: { tree: undefined },
  play: async ({ args, userEvent }) => {
    const d = await dialog();
    await expect(d.getByText("No conditions yet.")).toBeVisible();
    await userEvent.click(d.getByRole("button", { name: "Add group" }));
    await userEvent.selectOptions(d.getByRole("combobox", { name: "Operator" }), "less than");
    await userEvent.click(d.getByRole("button", { name: "Apply" }));
    await expect(d.getByRole("alert")).toHaveTextContent(
      "Sentinel amount less than needs a value.",
    );
    await expect(args.onApply).not.toHaveBeenCalled();
    await userEvent.type(d.getByRole("spinbutton", { name: "Value" }), "5");
    await userEvent.click(d.getByRole("button", { name: "Apply" }));
    // A group of one row stands for that row.
    await expect(args.onApply).toHaveBeenCalledWith({
      field: "attribute:amount",
      op: "less_than",
      value: 5,
    });
  },
};

/** On a phone the rows wrap and every control is a touch target. */
export const OnAPhone: Story = {
  name: "On a phone",
  globals: phone,
  play: async () => {
    const d = await dialog();
    await expect(d.getByRole("button", { name: "Apply" })).toBeVisible();
    await expect(d.getAllByRole("combobox", { name: "Field" })).toHaveLength(3);
  },
};

/** The dialog with its own open state and the control that opens it, as a list's Filter has. */
const Opened: Story["render"] = (args) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Sentinel advanced filter
      </button>
      <AdvancedFilter {...args} open={open} onOpenChange={setOpen} />
    </>
  );
};

/**
 * Rows edited outlast Escape (review S2): it opens again with them, and Cancel discards them, so
 * it opens next on the list's own filter; focus goes back to the control that opened it.
 */
export const EditsSurviveEscape: Story = {
  name: "Edits survive Escape",
  render: Opened,
  play: async ({ canvas, userEvent }) => {
    const opener = canvas.getByRole("button", { name: "Sentinel advanced filter" });
    await userEvent.click(opener);
    let d = await dialog();
    await userEvent.click(d.getAllByRole("button", { name: "Add condition" })[0] as HTMLElement);
    await waitFor(() => expect(d.getAllByRole("combobox", { name: "Field" })).toHaveLength(4));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(opener).toHaveFocus());
    await userEvent.click(opener);
    d = await dialog();
    await expect(d.getAllByRole("combobox", { name: "Field" })).toHaveLength(4);
    await userEvent.click(d.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(opener);
    d = await dialog();
    await expect(d.getAllByRole("combobox", { name: "Field" })).toHaveLength(3);
  },
};

/** On a phone Back closes it, as Escape does, and keeps the rows edited (CT-7). */
export const BackOnAPhone: Story = {
  name: "Back on a phone",
  globals: phone,
  render: Opened,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Sentinel advanced filter" }));
    const d = await dialog();
    await userEvent.click(d.getAllByRole("button", { name: "Add condition" })[0] as HTMLElement);
    window.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(canvas.getByRole("button", { name: "Sentinel advanced filter" }));
    await expect((await dialog()).getAllByRole("combobox", { name: "Field" })).toHaveLength(4);
  },
};
