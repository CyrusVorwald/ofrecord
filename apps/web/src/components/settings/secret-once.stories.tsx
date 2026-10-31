import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { layerShown } from "@/testing/stability";
import { phone } from "@/testing/stories";
import { SecretDialog } from "./secret-once";

const meta = {
  title: "Settings/Secret dialog",
  component: SecretDialog,
  args: {
    title: "Expense sync is installed",
    values: [
      ["Client id", "app_aZwtTSvT039l0W9k2d0IbDgT"],
      ["Client secret", "appsecret_cbet7I30KLhWX3UUjZKUQg6iBagF2Y0123456789abcdef"],
      ["Signing secret", "whsec_u0HxWEUNhPAqLytubfwTz7dhbRXX5rMp"],
    ],
    onDone: fn(),
  },
} satisfies Meta<typeof SecretDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

/** On a phone the sheet holds every value cut short beside its Copy, Done in reach, nothing wider. */
export const OnAPhone: Story = {
  name: "On a phone",
  globals: phone,
  play: async ({ args, userEvent }) => {
    const sheet = await layerShown("dialog", "Expense sync is installed");
    const box = sheet
      .getByRole("button", { name: "Done" })
      .closest('[role="dialog"]') as HTMLElement;
    await expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
    await userEvent.click(sheet.getByRole("button", { name: "Done" }));
    await expect(args.onDone).toHaveBeenCalled();
  },
};
