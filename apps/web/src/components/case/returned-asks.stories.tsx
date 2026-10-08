import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { returnedAsks, storyCase } from "@/testing/stories";
import { ReturnedAsks } from "./returned-asks";

const withAsks = (asked: ReturnType<typeof returnedAsks>) =>
  storyCase({ returned_asks: { documents: asked } });

const meta = {
  title: "Case/Returned asks",
  component: ReturnedAsks,
  args: { detail: withAsks(returnedAsks(["to_do", "to_do"])), requirementId: "documents" },
  decorators: [
    (Story) => (
      <div className="max-w-md p-4">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ReturnedAsks>;
export default meta;
type Story = StoryObj<typeof meta>;

/** On the requirement it reopened, a message: who sent it back, the reason, and each ask still to do. */
export const AllStillToDo: Story = {
  name: "All still to do",
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Sentinel Ada Approver sent this back and asked for 2 things."),
    ).toBeVisible();
    await expect(canvas.getByText("Sentinel the quote is not signed.")).toBeVisible();
    await expect(canvas.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Sentinel to_do ask 1.",
      "Sentinel to_do ask 2.",
    ]);
  },
};

/** Done, the doubt with the reason given past it, and the reviewer's to judge, as the read words them. */
export const Mixed: Story = {
  args: { detail: withAsks(returnedAsks(["done", "doubt", "judge"])) },
  play: async ({ canvas }) => {
    await expect(canvas.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Sentinel done ask 1.",
      "Sentinel doubt ask 2.Sentinel Riley Requester submitted anyway.",
      "Sentinel judge ask 3.",
    ]);
  },
};

/** On the requirement that returned it, once submitted again: the tally, and nothing left to do. */
export const TallyAll: Story = {
  name: "Tally, all done",
  args: {
    detail: withAsks(returnedAsks(["done", "done"], "Sentinel all 2 things were done.")),
    requirementId: "budget",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel all 2 things were done.")).toBeVisible();
    await expect(canvas.queryByRole("listitem")).toBeNull();
    await expect(canvas.queryByText(/sent this back/)).toBeNull();
  },
};

/** The tally of some, then the asks not done. */
export const TallySome: Story = {
  name: "Tally, some done",
  args: {
    detail: withAsks(returnedAsks(["done", "to_do", "doubt"], "Sentinel 1 of 3 were done.")),
    requirementId: "budget",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel 1 of 3 were done.")).toBeVisible();
    await expect(canvas.getByText("Quote and justification")).toBeVisible();
    await expect(canvas.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Sentinel to_do ask 2.",
      "Sentinel doubt ask 3.Sentinel Riley Requester submitted anyway.",
    ]);
  },
};

/** Read by anyone but the reviewer who returned it: the tally names the reviewer, as the read words it. */
export const TallyToAnother: Story = {
  name: "Tally, read by another",
  args: {
    detail: withAsks(
      returnedAsks(["done", "to_do"], "Sentinel 1 of 2 things Ada Approver asked for were done."),
    ),
    requirementId: "budget",
  },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Sentinel 1 of 2 things Ada Approver asked for were done."),
    ).toBeVisible();
    await expect(canvas.queryByText(/you asked for/)).toBeNull();
  },
};

/** One return that reopened two requirements: a tally for each, named. */
export const TwoReopened: Story = {
  name: "Two requirements reopened",
  args: {
    detail: storyCase({
      returned_asks: {
        documents: returnedAsks(["done"], "Sentinel the quote was done."),
        legal: returnedAsks(["to_do"], "Sentinel the legal ask was not done."),
      },
    }),
    requirementId: "budget",
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Quote and justification")).toBeVisible();
    await expect(canvas.getByText("Legal review")).toBeVisible();
    await expect(canvas.getByText("Sentinel the legal ask was not done.")).toBeVisible();
  },
};

/** Before it was submitted again, the requirement that returned it shows nothing. */
export const NotYetResubmitted: Story = {
  name: "Not yet resubmitted",
  args: { requirementId: "budget" },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.textContent).toBe("");
  },
};
