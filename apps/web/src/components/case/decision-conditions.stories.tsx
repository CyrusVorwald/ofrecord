import type { ChecklistLine } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { DecisionConditions } from "./decision-conditions";

const meta = {
  title: "Case/Decision conditions",
  decorators: [
    (Story) => (
      <div className="w-lg">
        <Story />
      </div>
    ),
  ],
} satisfies Meta;
export default meta;

const met: ChecklistLine[] = [
  { kind: "dependencies", met: true, sentence: "Sentinel the Reviewed milestone is reached." },
  { kind: "checks", met: true, sentence: "Sentinel the checks found no concern." },
  { kind: "separation", met: true, sentence: "Sentinel you did not submit this case." },
  { kind: "deadline", met: true, sentence: "Sentinel it is due on 11 May 2026." },
];

/** Every condition holds: each line muted after a green check. */
export const AllMet: StoryObj = {
  render: () => <DecisionConditions lines={met} />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("list", { name: "Before you decide" })).toBeVisible();
    await expect(canvas.getAllByRole("listitem")).toHaveLength(4);
    await expect(canvas.getAllByText("Met:", { exact: false })).toHaveLength(4);
  },
};

/** Some do not: what is missing, a check's concern, and who else must decide, in the foreground. */
export const SomeUnmet: StoryObj = {
  render: () => (
    <DecisionConditions
      summary="Sentinel 3 things to look at before you decide."
      lines={[
        { kind: "evidence", met: false, sentence: "Sentinel the quote is missing." },
        { kind: "checks", met: false, sentence: "Sentinel 1 check found a concern." },
        met[2] as ChecklistLine,
        {
          kind: "others",
          met: false,
          sentence: "Sentinel after yours, 1 more approval is needed.",
        },
      ]}
    />
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("Not yet:", { exact: false })).toHaveLength(2);
    // A check's concern is a warning, said as one.
    await expect(canvas.getByText("Concern:", { exact: false })).toBeVisible();
    await expect(canvas.getByText("Sentinel the quote is missing.")).toBeVisible();
    // The engine's one line heads the list and describes it.
    await expect(
      canvas.getByRole("list", { name: "Before you decide" }),
    ).toHaveAccessibleDescription("Sentinel 3 things to look at before you decide.");
  },
};

/** A check still running: not met, a muted clock, and never "no concern". */
export const CheckRunning: StoryObj = {
  render: () => (
    <DecisionConditions
      lines={[
        {
          kind: "checks",
          met: false,
          running: true,
          sentence: "Sentinel the check Vendor on quote is still running.",
        },
      ]}
    />
  ),
  play: async ({ canvas, canvasElement }) => {
    await expect(canvas.getByText("Running:", { exact: false })).toBeVisible();
    await expect(canvasElement.querySelector("svg")).toHaveClass("text-muted-foreground");
  },
};

/** A deadline that passed: the clock in amber, not met. */
export const Overdue: StoryObj = {
  render: () => (
    <DecisionConditions
      lines={[{ kind: "deadline", met: false, sentence: "Sentinel it was due 2 days ago." }]}
    />
  ),
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("svg")).toHaveClass("text-warning");
  },
};

/** A requirement with no conditions shows nothing. */
export const None: StoryObj = {
  render: () => <DecisionConditions lines={[]} />,
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("ul")).toBeNull();
  },
};
