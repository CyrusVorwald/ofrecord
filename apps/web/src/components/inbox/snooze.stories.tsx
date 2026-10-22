import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { firstSnoozeDay } from "@/lib/inbox";
import { SnoozeDialog } from "./snooze";

// The custom snooze, Linear's: a calendar and a time (docs/client-architecture.md, The Inbox).

const meta = {
  title: "Inbox/Snooze dialog",
  component: SnoozeDialog,
  args: { open: true, onOpenChange: fn(), onSnooze: fn() },
} satisfies Meta<typeof SnoozeDialog>;
export default meta;
type Story = StoryObj<typeof meta>;

const dialog = () => within(screen.getByRole("dialog", { name: "Snooze until" }));

/** The day after tomorrow at 14:30, as the reader chooses it: the calendar's day, then the time. */
const dayAfter = () => {
  const day = firstSnoozeDay(new Date());
  day.setDate(day.getDate() + 1);
  return day;
};

/**
 * From the pane's menu, Custom: the calendar open on tomorrow, chosen, days before it and past a
 * year off; 9:00; and Snooze, which ends at the day and time chosen.
 */
export const Custom: Story = {
  play: async ({ args, userEvent }) => {
    const shown = dialog();
    await waitFor(() => expect(shown.getByRole("grid")).toBeVisible());
    await expect(shown.getByLabelText("Time")).toHaveValue("09:00");
    await expect(shown.queryByRole("list", { name: "Snooze until" })).toBeNull();
    const target = dayAfter();
    // The calendar may open on a month the day after tomorrow is not in.
    if (target.getMonth() !== firstSnoozeDay(new Date()).getMonth())
      await userEvent.click(shown.getByRole("button", { name: /next/i }));
    const day = document.querySelector(`[data-day="${target.toLocaleDateString()}"]`);
    await userEvent.click(day as HTMLElement);
    const time = shown.getByLabelText("Time");
    await userEvent.clear(time);
    await userEvent.type(time, "14:30");
    await userEvent.click(shown.getByRole("button", { name: "Snooze" }));
    target.setHours(14, 30, 0, 0);
    await waitFor(() => expect(args.onSnooze).toHaveBeenCalledWith(target));
    await expect(args.onOpenChange).toHaveBeenCalledWith(false);
  },
};

/**
 * Where there is no pane, as on a phone: Linear's choices first, then the day as a control whose
 * popover holds the calendar, and the time.
 */
export const WithPresets: Story = {
  name: "With presets",
  args: { presets: true },
  globals: { viewport: { value: "phone" } },
  play: async ({ args, userEvent }) => {
    const shown = dialog();
    const choices = within(shown.getByRole("list", { name: "Snooze until" }));
    // Once the dialog has faded in.
    await waitFor(() => expect(choices.getByRole("button", { name: /^Tomorrow/ })).toBeVisible());
    await expect(shown.queryByRole("grid")).toBeNull();
    await userEvent.click(shown.getByRole("button", { name: "Day" }));
    // Once the popover has faded in.
    await waitFor(() => expect(screen.getByRole("grid")).toBeVisible());
    await userEvent.keyboard("{Escape}");
    await userEvent.click(choices.getByRole("button", { name: /^Tomorrow/ }));
    await expect(args.onSnooze).toHaveBeenCalledOnce();
  },
};

/**
 * The same choices set a reminder about a case, as Linear's ⇧H "Remind me at…" (wave 7, IW-7):
 * the dialog and its list are named for it, and its button says Remind me.
 */
export const RemindMe: Story = {
  name: "Remind me",
  args: { presets: true, purpose: "remind" },
  play: async ({ args, userEvent }) => {
    const shown = within(screen.getByRole("dialog", { name: "Remind me at" }));
    const choices = within(shown.getByRole("list", { name: "Remind me at" }));
    await waitFor(() => expect(choices.getByRole("button", { name: /^Tomorrow/ })).toBeVisible());
    await expect(shown.getByRole("button", { name: "Remind me" })).toBeVisible();
    await userEvent.click(choices.getByRole("button", { name: /^Tomorrow/ }));
    await expect(args.onSnooze).toHaveBeenCalledOnce();
  },
};
