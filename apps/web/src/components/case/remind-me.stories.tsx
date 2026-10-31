import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, screen, waitFor } from "storybook/test";
import { keys } from "@/lib/keys";
import { json } from "@/testing/fixtures";
import { CASE_ID, mockApi, PROJECT_ID, pinClock } from "@/testing/stories";
import { RemindMe } from "./remind-me";

// "Remind me" on a case (wave 7, IW-7): ⇧H opens the When chooser as "Remind me at…" (daily
// walkthrough D-4); once set, a chip says when and its cross removes it.

// The reminder's time, a day after the clock the stories that show it pin, since the chip leaves
// once its time has come (end-of-wave: the date passed on 23 October and the story failed).
const at = "2026-10-23T09:00:00.000Z";
const before = "2026-10-22T09:00:00.000Z";
const where = { projectId: PROJECT_ID, caseId: CASE_ID };
const cancelled: unknown[] = [];

const meta = {
  title: "Case/Remind me",
  component: RemindMe,
  args: { where, open: false, onOpenChange: fn() },
  decorators: [
    (Story) => (
      <div className="flex items-center gap-2 p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof RemindMe>;
export default meta;
type Story = StoryObj<typeof meta>;

/** With none set, nothing shows; ⇧H asks to open the choices. */
export const NoneSet: Story = {
  name: "None set",
  parameters: { queries: [[keys.lists("my-reminders"), { items: [] }]] },
  play: async ({ args, canvas, userEvent }) => {
    await expect(canvas.queryByText(/Reminder/)).toBeNull();
    await userEvent.keyboard("{Shift>}H{/Shift}");
    await expect(args.onOpenChange).toHaveBeenCalledWith(true);
  },
};

/** Set, a quiet chip says when; its cross removes it. */
export const IsSet: Story = {
  name: "Set",
  parameters: {
    queries: [
      [
        keys.lists("my-reminders"),
        { items: [{ case_id: CASE_ID, project_id: PROJECT_ID, remind_at: at }] },
      ],
    ],
  },
  beforeEach: () => {
    const unpin = pinClock(before);
    cancelled.length = 0;
    mockApi([
      [
        /^POST .*\/cancel-reminder$/,
        (_request, body) => {
          cancelled.push(body);
          return json(200, {
            case_id: CASE_ID,
            project_id: PROJECT_ID,
            remind_at: null,
            previous: at,
          });
        },
      ],
    ]);
    return unpin;
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(/Reminder/)).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Remove reminder" }));
    await waitFor(() => expect(cancelled).toHaveLength(1));
  },
};

/** RemindMe open, holding its own open state, as the case page does. */
function OpenAtFirst(args: Parameters<typeof RemindMe>[0]) {
  const [open, setOpen] = useState(true);
  return (
    <RemindMe
      {...args}
      open={open}
      onOpenChange={(next) => {
        args.onOpenChange(next);
        setOpen(next);
      }}
    />
  );
}

/** Open, the chooser is named for a reminder; Escape closes it. */
export const Choosing: Story = {
  render: (args) => <OpenAtFirst {...args} />,
  parameters: { queries: [[keys.lists("my-reminders"), { items: [] }]] },
  play: async ({ args, userEvent }) => {
    const field = await screen.findByRole("combobox", { name: "Remind me at…" });
    await waitFor(() => expect(field).toHaveFocus());
    await expect(screen.queryByRole("option", { name: /^Remove reminder/ })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(args.onOpenChange).toHaveBeenCalledWith(false));
    await waitFor(() => expect(document.querySelector("[data-base-ui-focus-guard]")).toBeNull());
  },
};
