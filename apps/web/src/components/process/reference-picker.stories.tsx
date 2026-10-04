import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { type Option, ReferencePicker } from "./reference-picker";

const options: Option[] = [
  { value: "documents", label: "Sentinel documents", group: "Requirements" },
  { value: "budget", label: "Sentinel budget review", group: "Requirements" },
  { value: "legal", label: "Sentinel legal review", group: "Requirements" },
  { value: "reviewed", label: "Sentinel reviewed", group: "Milestones" },
];

/** The picker as a form holds it: its value kept as chosen. */
function Picker(props: { value: string[]; options: Option[]; problem?: string }) {
  const [value, setValue] = useState(props.value);
  return (
    <div className="max-w-md">
      <ReferencePicker
        id="waits"
        label="Waits for"
        options={props.options}
        value={value}
        onChange={setValue}
        problem={props.problem}
      />
    </div>
  );
}

const meta = {
  title: "Process/Reference picker",
  component: Picker,
  args: { value: [], options: options.map(({ group: _group, ...o }) => o) },
} satisfies Meta<typeof Picker>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing chosen: the field, labelled, and the options a press shows. */
export const Empty: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("combobox", { name: "Waits for" }));
    const list = within(document.body).getByRole("listbox");
    await expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(options.map((o) => o.label));
  },
};

/** Three chosen, each a chip with its own remove control named for it. */
export const ThreeChips: Story = {
  args: { value: ["documents", "budget", "legal"] },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Remove Sentinel budget review" }));
    await expect(
      canvas.queryByRole("button", { name: "Remove Sentinel budget review" }),
    ).toBeNull();
    await expect(canvas.getAllByRole("button", { name: /^Remove / }).length).toBe(2);
  },
};

/** Escape with the list closed keeps every chip: it closes, and clears nothing. */
export const EscapeKeeps: Story = {
  args: { value: ["documents", "budget"] },
  play: async ({ canvas }) => {
    canvas.getByRole("combobox", { name: "Waits for" }).focus();
    await userEvent.keyboard("{Escape}");
    await expect(canvas.getAllByRole("button", { name: /^Remove / }).length).toBe(2);
  },
};

/** A value no option has, as the API may have saved it, shows as it is, and a problem marks it. */
export const UnknownValue: Story = {
  args: { value: ["retired-policy"], problem: "Sentinel a problem at the field." },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Remove retired-policy" })).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Waits for" })).toHaveAccessibleDescription(
      "Sentinel a problem at the field.",
    );
  },
};

/** Requirements and milestones in their own groups, each under its name. */
export const Grouped: Story = {
  args: { options },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("combobox", { name: "Waits for" }));
    const body = within(document.body);
    await expect(body.getByRole("group", { name: "Milestones" })).toHaveTextContent(
      "Sentinel reviewed",
    );
    await expect(
      within(body.getByRole("listbox"))
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(options.map((o) => o.label));
  },
};
