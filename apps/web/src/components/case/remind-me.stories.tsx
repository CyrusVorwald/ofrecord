import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { json } from "@/testing/fixtures";
import { CASE_ID, mockApi, PROJECT_ID } from "@/testing/stories";
import { RemindMe } from "./remind-me";

// "Remind me" on a case (wave 7, IW-7): ⇧H opens the snooze choices as "Remind me at"; once set, a
// chip says when and its cross removes it.

// A time after any day the stories run, since the chip leaves once its time has come.
const at = "2099-10-23T09:00:00.000Z";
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
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByText(/Reminder/)).toBeInTheDocument();
    await userEvent.click(canvas.getByRole("button", { name: "Remove reminder" }));
    await waitFor(() => expect(cancelled).toHaveLength(1));
  },
};

/** Open, the choices are named for a reminder. */
export const Choosing: Story = {
  args: { open: true },
  parameters: { queries: [[keys.lists("my-reminders"), { items: [] }]] },
  play: async () => {
    const dialog = within(await screen.findByRole("dialog", { name: "Remind me at" }));
    await waitFor(() => expect(dialog.getByRole("button", { name: "Remind me" })).toBeVisible());
  },
};
