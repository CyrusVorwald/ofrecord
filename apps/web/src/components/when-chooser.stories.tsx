import { Button } from "@ofrecord/ui/components/button";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { ClockIcon } from "lucide-react";
import { useState } from "react";
import { expect, fn, screen, userEvent, waitFor, within } from "storybook/test";
import { expectStill } from "@/testing/stability";
import { WHEN_HINT, WhenChooser } from "./when-chooser";

// One When chooser for Snooze, Remind me and Away (wave 7, daily walkthrough D-3 and D-4): typed
// text at the top, what it reads as first, the presets it names, then Pick a date.

/** A row with a clock that opens the chooser beside it, as the Inbox pane's header has one. */
function Row({
  onChoose,
  purpose = "snooze",
  current,
}: {
  onChoose: (until: Date) => void;
  purpose?: "snooze" | "remind";
  current?: { label: string; detail: string; run: () => void };
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center justify-between gap-2 p-4">
      <span>Case 15 Courier account</span>
      <WhenChooser
        purpose={purpose}
        open={open}
        onOpenChange={setOpen}
        onChoose={onChoose}
        current={current}
        trigger={
          <Button variant="ghost" size="icon-sm" aria-label="Snooze">
            <ClockIcon aria-hidden />
          </Button>
        }
      />
    </div>
  );
}

const meta = {
  title: "Layers/When chooser",
  component: Row,
  args: { onChoose: fn() },
} satisfies Meta<typeof Row>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Opens the chooser by its control: the field, focused. */
async function open(canvas: ReturnType<typeof within>) {
  const control = canvas.getByRole("button", { name: "Snooze" });
  await expectStill(control, "press");
  const field = await screen.findByRole("combobox", { name: "Snooze until…" });
  await waitFor(() => expect(field).toHaveFocus());
  return { control, field };
}

/** Waits for the layer and its focus guards to go, as they do once it closes. */
const closed = () =>
  waitFor(() =>
    expect(document.body.querySelector("[data-base-ui-focus-guard], [role=listbox]")).toBeNull(),
  );

/** Opened by its control: the presets with their times, Enter takes the first, An hour from now. */
export const Presets: Story = {
  play: async ({ canvas, args }) => {
    await open(canvas);
    const list = within(screen.getByRole("listbox"));
    await expect(list.getByRole("option", { name: /^An hour from now/ })).toBeVisible();
    await expect(list.getByRole("option", { name: /^Tomorrow/ })).toBeVisible();
    await expect(list.getByRole("option", { name: "Pick a date…" })).toBeVisible();
    const before = Date.now();
    await userEvent.keyboard("{Enter}");
    await expect(args.onChoose).toHaveBeenCalledOnce();
    const until = (args.onChoose as ReturnType<typeof fn>).mock.calls[0]?.[0] as Date;
    expect(Math.round((until.getTime() - before) / 60_000)).toBe(60);
    await closed();
  },
};

/**
 * With a snooze in force, Unsnooze is offered after the presets, so Enter with nothing typed still
 * takes the first preset, as the plan said (review N14); Escape keeps what was typed for the next
 * open (CT-2, review N7).
 */
export const InForce: Story = {
  name: "A snooze in force",
  args: { current: { label: "Unsnooze", detail: "Fri 23 Oct, 09:00", run: fn() } },
  play: async ({ canvas, args }) => {
    await open(canvas);
    const options = within(screen.getByRole("listbox")).getAllByRole("option");
    await expect(options[0]).toHaveTextContent(/^An hour from now/);
    await expect(options.at(-2)).toHaveTextContent(/^Unsnooze/);
    await userEvent.keyboard("{Enter}");
    await expect(args.onChoose).toHaveBeenCalledOnce();
    await expect(args.current?.run).not.toHaveBeenCalled();
    await closed();
    const { field } = await open(canvas);
    await userEvent.type(field, "tomo");
    await userEvent.keyboard("{Escape}");
    await closed();
    const again = await open(canvas);
    await expect(again.field).toHaveValue("tomo");
    await userEvent.keyboard("{Escape}");
    await closed();
  },
};

/** On a phone, the same list is a sheet at the foot of the screen (CT-7), its field focused. */
export const Phone: Story = {
  globals: { viewport: { value: "phone" } },
  play: async ({ canvas }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Snooze" }));
    const sheet = await screen.findByRole("dialog", { name: "Snooze until" });
    await waitFor(() =>
      expect(Math.round(sheet.getBoundingClientRect().bottom)).toBe(window.innerHeight),
    );
    await waitFor(() =>
      expect(within(sheet).getByRole("combobox", { name: "Snooze until…" })).toHaveFocus(),
    );
    await userEvent.keyboard("{Escape}");
    await closed();
  },
};

/**
 * A typed time leads the list with what it reads as and when, Linear's command input: Enter takes
 * it.
 */
export const Typed: Story = {
  play: async ({ canvas, args }) => {
    await open(canvas);
    await userEvent.keyboard("tomorrow 9am");
    const first = await screen.findByRole("option", { name: /^Tomorrow at 09:00/ });
    await expect(first).toHaveAttribute("data-highlighted");
    await userEvent.keyboard("{Enter}");
    // In the zone the page shows times in, UTC for a story (review S6).
    const until = new Date();
    until.setUTCDate(until.getUTCDate() + 1);
    until.setUTCHours(9, 0, 0, 0);
    await expect(args.onChoose).toHaveBeenCalledWith(until);
    await closed();
  },
};

/** Text that reads as no time and names no preset: the hint in the first row, never chosen. */
export const Unread: Story = {
  play: async ({ canvas, args }) => {
    await open(canvas);
    await userEvent.keyboard("whenever");
    const hint = await screen.findByRole("option", { name: WHEN_HINT });
    await expect(hint).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Enter}");
    await expect(args.onChoose).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await closed();
  },
};

/**
 * Typing a preset's word narrows the list to it, as Linear's menu filters; Escape closes it and
 * focus is back on the control that opened it (KB-4).
 */
export const Filtered: Story = {
  play: async ({ canvas }) => {
    const { control } = await open(canvas);
    await userEvent.keyboard("next");
    await waitFor(() =>
      expect(
        screen.getAllByRole("option").map((o) => o.querySelector("span")?.textContent),
      ).toEqual(["Next week", "Pick a date…"]),
    );
    await userEvent.keyboard("{Escape}");
    await closed();
    await waitFor(() => expect(control).toHaveFocus());
  },
};

/**
 * Pick a date opens the calendar on its own page in the same layer, nothing chosen in it; a day
 * then a time chooses; Escape climbs back to the list, and again closes it, focus on the control.
 */
export const PickADate: Story = {
  name: "Pick a date",
  play: async ({ canvas, args }) => {
    const { control } = await open(canvas);
    await userEvent.click(screen.getByRole("option", { name: "Pick a date…" }));
    const page = await screen.findByRole("region", { name: "Pick a date" });
    await expect(within(page).queryByRole("gridcell", { selected: true })).toBeNull();
    await expect(within(page).getByText("Choose a day, then a time.")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Snooze until…" })).toHaveFocus(),
    );
    await userEvent.click(screen.getByRole("option", { name: "Pick a date…" }));
    // Tomorrow on the wall clock of the zone the page shows times in, UTC for a story (S6): the
    // calendar's days are that zone's, held as local dates.
    const now = new Date();
    const day = new Date(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    if (day.getDate() === 1)
      await userEvent.click(
        within(screen.getByRole("region")).getByRole("button", { name: /next/i }),
      );
    await waitFor(() =>
      expect(document.querySelector(`[data-day="${day.toLocaleDateString()}"]`)).not.toBeNull(),
    );
    // By the keyboard, as the package's calendar test does, through the chooser's own layer and
    // keys, which could take the arrows or Enter: ArrowRight moves focus from the month's last day
    // to the next month's first, whatever today is, and Enter picks that day, its node still the
    // one focused (quality sweep ui A-1).
    const dayNode = (date: Date) =>
      document.querySelector<HTMLElement>(`button[data-day="${date.toLocaleDateString()}"]`);
    const last = new Date(day.getFullYear(), day.getMonth() + 1, 0);
    (dayNode(last) as HTMLElement).focus();
    const after = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
    await userEvent.keyboard("{ArrowRight}");
    await waitFor(() => expect(dayNode(after)).toHaveFocus());
    const picked = dayNode(after);
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(dayNode(after)).toHaveAttribute("data-selected-single", "true"));
    await expect(picked).toHaveFocus();
    await expect(dayNode(after)).toBe(picked);
    await userEvent.click(await screen.findByRole("button", { name: "14:00" }));
    await expect(args.onChoose).toHaveBeenCalledWith(
      new Date(Date.UTC(after.getFullYear(), after.getMonth(), after.getDate(), 14)),
    );
    await closed();
    await waitFor(() => expect(control).toHaveFocus());
  },
};
