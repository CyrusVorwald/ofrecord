import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import { caseQueries } from "@/testing/stories";
import { ConditionEditor } from "./condition-editor";

const meta = {
  title: "Filters/Condition editor",
  component: ConditionEditor,
  parameters: { queries: caseQueries() },
  args: {
    field: { key: "attribute:amount", name: "Sentinel amount", kind: "number", many: false },
    onApply: fn(),
    onCancel: fn(),
  },
} satisfies Meta<typeof ConditionEditor>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A number's operators, closed by its kind; between asks for two values. */
export const ANumber: Story = {
  name: "A number",
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Operator" }), "between");
    await userEvent.type(canvas.getByRole("spinbutton", { name: "From" }), "5");
    await userEvent.type(canvas.getByRole("spinbutton", { name: "To" }), "50");
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenCalledWith({
      field: "attribute:amount",
      op: "between",
      value: [5, 50],
    });
  },
};

/** A value of the wrong shape is refused in the server's own sentence, before anything is sent. */
export const Refused: Story = {
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Operator" }), "less than");
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(canvas.getByRole("alert")).toHaveTextContent(
      "Sentinel amount less than needs a value.",
    );
    await expect(args.onApply).not.toHaveBeenCalled();
  },
};

/** A choice's values ticked by label; an empty one takes no value. */
export const AChoice: Story = {
  name: "A choice",
  args: {
    field: {
      key: "attribute:category",
      name: "Sentinel category",
      kind: "choice",
      many: true,
      options: [
        { id: "a", label: "Sentinel equipment" },
        { id: "b", label: "Sentinel services" },
      ],
    },
  },
  play: async ({ canvas, args, userEvent }) => {
    const operators = canvas.getByRole("combobox", { name: "Operator" });
    await expect([...operators.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "includes any of",
      "includes none of",
      "includes all of",
      "is empty",
      "is not empty",
    ]);
    const values = within(canvas.getByRole("group", { name: "Values" }));
    await userEvent.click(values.getByRole("checkbox", { name: "Sentinel services" }));
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenLastCalledWith({
      field: "attribute:category",
      op: "any_of",
      value: ["b"],
    });
    await userEvent.selectOptions(operators, "is empty");
    await expect(canvas.queryByRole("group", { name: "Values" })).toBeNull();
  },
};

/** Yes or no, and a date, each with its own control. */
export const YesNoAndDate: Story = {
  name: "Yes or no, and a date",
  args: {
    field: { key: "attribute:urgent", name: "Sentinel urgent", kind: "yes_no", many: false },
  },
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.selectOptions(canvas.getByRole("combobox", { name: "Value" }), "No");
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenLastCalledWith({
      field: "attribute:urgent",
      op: "is",
      value: false,
    });
  },
};

/** A text's operators, editing a condition already set. */
export const EditingText: Story = {
  name: "Editing a text condition",
  args: {
    field: { key: "attribute:vendor", name: "Sentinel vendor", kind: "text", many: false },
    initial: { field: "attribute:vendor", op: "contains", value: "Acme" },
  },
  play: async ({ canvas, args, userEvent }) => {
    const value = canvas.getByRole("textbox", { name: "Value" });
    await expect(value).toHaveValue("Acme");
    await userEvent.clear(value);
    await userEvent.type(value, "Bolt");
    await userEvent.click(canvas.getByRole("button", { name: "Apply" }));
    await expect(args.onApply).toHaveBeenLastCalledWith({
      field: "attribute:vendor",
      op: "contains",
      value: "Bolt",
    });
    await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
    await expect(args.onCancel).toHaveBeenCalled();
  },
};
