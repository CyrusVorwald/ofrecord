import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import type { ListField } from "@/lib/query-fields";
import { caseQueries, phone, wide } from "@/testing/stories";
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
    await waitFor(() =>
      expect(d.getByRole("button", { name: "Group 1 of 2" })).toBeInTheDocument(),
    );
    d.getByRole("button", { name: "Condition 2 of 2" }).focus();
    await userEvent.keyboard("{Control>}d{/Control}");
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
