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

/** The Remind me dialog with `text` typed into its field, once the field has focus. */
const typedIn = async (
  text: string,
  userEvent: { type: (e: Element, t: string) => Promise<void> },
) => {
  const shown = within(screen.getByRole("dialog", { name: "Remind me at" }));
  const field = shown.getByRole("textbox", { name: "Remind me at…" });
  await waitFor(() => expect(field).toHaveFocus());
  await userEvent.type(field, text);
  return { shown, field };
};

/**
 * A time typed, as Linear's command input reads it: "in 2 minutes" becomes the first choice, with
 * when at its right, and Enter takes it; the presets narrow to what is typed.
 */
export const Typed: Story = {
  name: "A time typed",
  args: { presets: true, purpose: "remind" },
  play: async ({ args, userEvent }) => {
    const { shown, field } = await typedIn("in 2 minutes", userEvent);
    await expect(shown.getByRole("button", { name: /^In 2 minutes/ })).toBeVisible();
    await expect(shown.queryByRole("list", { name: "Remind me at" })).toBeNull();
    const before = Date.now();
    await userEvent.keyboard("{Enter}");
    await expect(args.onSnooze).toHaveBeenCalledOnce();
    const until = (args.onSnooze as unknown as { mock: { calls: [Date][] } }).mock.calls[0]?.[0];
    expect(Math.abs((until?.getTime() ?? 0) - before - 120_000)).toBeLessThan(10_000);
    // The presets narrow to what is typed.
    await userEvent.clear(field);
    await userEvent.type(field, "tom");
    await expect(
      within(shown.getByRole("list", { name: "Remind me at" })).getAllByRole("button"),
    ).toHaveLength(1);
  },
};

/**
 * A time typed, then the dialog's own button pressed rather than Enter: it sets the time typed,
 * not the day and time below it (the daily walkthrough, D-4), for Snooze and Remind me alike.
 */
export const TypedThenButton: Story = {
  name: "A time typed, then the button",
  args: { presets: true, purpose: "remind" },
  play: async ({ args, userEvent }) => {
    const { shown } = await typedIn("in 2 hours", userEvent);
    await expect(shown.getByRole("button", { name: /^In 2 hours/ })).toBeVisible();
    const before = Date.now();
    await userEvent.click(shown.getByRole("button", { name: "Remind me" }));
    await waitFor(() => expect(args.onSnooze).toHaveBeenCalledOnce());
    const until = (args.onSnooze as unknown as { mock: { calls: [Date][] } }).mock.calls[0]?.[0];
    expect(Math.abs((until?.getTime() ?? 0) - before - 2 * 3_600_000)).toBeLessThan(10_000);
  },
};

/** A time typed, then a time chosen below it: the last one chosen is what the button sets. */
export const TypedThenChosen: Story = {
  name: "A time typed, then one chosen",
  play: async ({ args, userEvent }) => {
    const shown = dialog();
    const field = shown.getByRole("textbox", { name: "Snooze until…" });
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.type(field, "in 2 hours");
    const time = shown.getByLabelText("Time");
    await userEvent.clear(time);
    await userEvent.type(time, "14:30");
    await expect(field).toHaveValue("");
    await userEvent.click(shown.getByRole("button", { name: "Snooze" }));
    const target = firstSnoozeDay(new Date());
    target.setHours(14, 30, 0, 0);
    await waitFor(() => expect(args.onSnooze).toHaveBeenCalledWith(target));
  },
};
