import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { ApiError } from "@/lib/api";
import { layerShown } from "@/testing/stability";
import { offline } from "@/testing/stories";
import { DeadlinesLine } from "./calendar";

/** The line a working calendar's save leaves under its controls, its room held (review M4). */
const meta = {
  title: "Settings/Calendar's deadlines line",
  component: DeadlinesLine,
  args: { plan: { cases: 3, moved: 7 }, pending: false, error: null, onDone: fn() },
  decorators: [
    (Story) => (
      <div className="max-w-xl p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DeadlinesLine>;
export default meta;
type Story = StoryObj<typeof meta>;

/** After a save that leaves deadlines on the earlier calendar: how many, with Move them. */
export const SomeToMove: Story = {
  name: "Some to move",
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("7 open deadlines in 3 cases still count on the earlier calendar."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Move them" })).toBeVisible();
  },
};

/** Nothing to move: nothing is said, the room held. */
export const NothingToMove: Story = {
  name: "Nothing to move",
  args: { plan: { cases: 0, moved: 0 } },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.textContent).toBe("");
  },
};

/** While the save's dry run is out. */
export const Counting: Story = {
  args: { plan: undefined, pending: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Counting the open deadlines…")).toBeVisible();
  },
};

/** The dry run refused: its sentence where the line goes. */
export const Refused: Story = {
  args: {
    plan: undefined,
    error: new ApiError(503, {
      error: { code: "unavailable", message: "Sentinel could not count.", request_id: null },
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel could not count.")).toBeVisible();
  },
};

/** Offline, Move's act is disabled with the shared offline sentence as its reason. */
export const Offline: Story = {
  beforeEach: offline,
  decorators: [
    (Story) => (
      <>
        <p id="settings-offline">You are offline. Changes need a connection.</p>
        <Story />
      </>
    ),
  ],
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Move them" }));
    const asking = await layerShown("alertdialog");
    const act = asking.getByRole("button", { name: "Move 7 deadlines" });
    await expect(act).toHaveAttribute("aria-disabled", "true");
    await expect(act).toHaveAccessibleDescription("You are offline. Changes need a connection.");
  },
};
