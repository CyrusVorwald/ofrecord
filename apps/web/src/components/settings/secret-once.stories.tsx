import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, waitFor } from "storybook/test";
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

/**
 * On a phone, Back before a copy asks first and Keep it open leaves the sheet as it was, its
 * history entry kept, so the next Back asks again rather than leaving the page (re-check M3).
 */
export const BackAsksFirst: Story = {
  name: "Back asks first",
  globals: phone,
  play: async ({ args, userEvent }) => {
    const sheet = await layerShown("dialog", "Expense sync is installed");
    const depth = window.history.length;
    for (const round of [1, 2]) {
      window.history.back();
      const asking = await layerShown("alertdialog", "Close without copying?");
      await waitFor(() =>
        expect(asking.getByRole("button", { name: "Keep it open" })).toHaveFocus(),
      );
      await userEvent.click(asking.getByRole("button", { name: "Keep it open" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      await expect(sheet.getByRole("button", { name: "Done" }), `round ${round}`).toBeVisible();
    }
    await expect(window.history.length).toBeGreaterThanOrEqual(depth);
    await expect(args.onDone).not.toHaveBeenCalled();
    await userEvent.click(sheet.getByRole("button", { name: "Done" }));
    await expect(args.onDone).toHaveBeenCalled();
  },
};
