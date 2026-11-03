import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useState } from "react";
import { expect, waitFor } from "storybook/test";
import { type ChoiceOption, OptionsEditor } from "./options-editor";

const saved: ChoiceOption[] = [
  { id: "equipment", label: "Sentinel equipment" },
  { id: "services", label: "Sentinel services" },
];

/** The editor holding its options as a card does, so typing and adding show. */
function Holder(props: Omit<ComponentProps<typeof OptionsEditor>, "onChange">) {
  const [options, setOptions] = useState(props.options);
  return <OptionsEditor {...props} options={options} onChange={setOptions} />;
}

const meta = {
  title: "Objects/Options editor",
  component: Holder,
  args: {
    id: "options",
    options: saved,
    removable: (id: string) => !saved.some((o) => o.id === id),
  },
} satisfies Meta<typeof Holder>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Saved options are labels to rename, with no Remove. */
export const Saved: Story = {
  play: async ({ canvas, userEvent }) => {
    const first = canvas.getByRole("textbox", { name: "Option 1" });
    await userEvent.type(first, " and tools");
    await expect(first).toHaveValue("Sentinel equipment and tools");
    await expect(canvas.queryByRole("button", { name: /^Remove/ })).toBeNull();
  },
};

/** Add option puts focus in the new label; Remove takes it away and focus goes to the one before. */
export const Adding: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add option" }));
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Option 3" })).toHaveFocus());
    await userEvent.keyboard("Sentinel travel");
    await userEvent.click(canvas.getByRole("button", { name: "Remove option 3" }));
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Option 2" })).toHaveFocus());
    await expect(canvas.queryByRole("textbox", { name: "Option 3" })).toBeNull();
  },
};

/** A new choice with none: Add option alone, and every option it adds can be removed. */
export const Empty: Story = {
  args: { options: [], removable: () => true },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Add option" }));
    await expect(canvas.getByRole("button", { name: "Remove option 1" })).toBeVisible();
  },
};

/** The server's problem with the options describes the group. */
export const Problem: Story = {
  args: { problem: "Sentinel add an option." },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("group", { name: "Options" })).toHaveAccessibleDescription(
      "Sentinel add an option.",
    );
  },
};

/** Enter in a label adds the next option, with focus in it. */
export const EnterAdds: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("textbox", { name: "Option 2" }));
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(canvas.getByRole("textbox", { name: "Option 3" })).toHaveFocus());
  },
};

/** A problem at one label marks that label, and it reads the problem out. */
export const LabelProblem: Story = {
  args: { problem: "Sentinel each option needs a label.", invalid: 1 },
  play: async ({ canvas }) => {
    const label = canvas.getByRole("textbox", { name: "Option 2" });
    await expect(label).toHaveAttribute("aria-invalid", "true");
    await expect(label).toHaveAccessibleDescription("Sentinel each option needs a label.");
    await expect(canvas.getByRole("textbox", { name: "Option 1" })).not.toHaveAttribute(
      "aria-invalid",
    );
  },
};
