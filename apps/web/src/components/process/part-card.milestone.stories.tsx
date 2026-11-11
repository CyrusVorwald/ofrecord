import type { ProcessDefinition } from "@ofrecord/schemas";
import type { StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { json } from "@/testing/fixtures";
import {
  editorApi as api,
  editorMeta,
  opened,
  purchaseDefinition,
  sentinelOutcomes,
  sentinelSentences,
  unfolded,
  withShell,
  withToaster,
} from "@/testing/stories";

/** The purchase request with the budget review waiting for the submitted milestone. */
const waiting: ProcessDefinition = {
  ...purchaseDefinition,
  requirements: purchaseDefinition.requirements.map((r) =>
    r.id === "budget" ? { ...r, dependsOn: ["documents", "submitted"] } : r,
  ),
  stages: purchaseDefinition.stages?.map((s) => ({ ...s, entersWhen: "submitted" })),
};
const sentences = sentinelSentences(waiting).milestones as Record<"submitted" | "approved", string>;

const meta = { title: "Process/Milestone card", ...editorMeta(api([], { draft: waiting })) };
export default meta;
type Story = StoryObj<typeof meta>;

const card = (canvas: ReturnType<typeof within>, id: keyof typeof sentences) =>
  canvas.getByRole("button", { name: sentences[id] });

/**
 * A milestone is the stack's end, its card its sentence; opened, the sentence stays over its name,
 * what it requires as chips, and how it ends the case. Escape closes it and returns focus to it.
 */
export const Opens: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "approved")).toBeVisible());
    await userEvent.click(card(canvas, "approved"));
    const fields = opened(canvas, "Sentinel approved");
    await waitFor(() => expect(fields.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(
      fields.getByRole("button", { name: "Remove Sentinel budget review" }),
    ).toBeVisible();
    await expect(fields.getByRole("combobox", { name: "Ends the case" })).toHaveValue("approved");
    // Its sentence on its row, which stays, and in its card in the side panel.
    await expect(canvas.getAllByText(sentences.approved)).toHaveLength(2);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(card(canvas, "approved")).toHaveFocus());
  },
};

/**
 * Removing a milestone takes it out of what waits for it and the stage entered at it, and focus
 * goes to the milestone after it.
 */
export const RemovePrunes: Story = {
  play: async ({ canvas }) => {
    await waitFor(() => expect(card(canvas, "submitted")).toBeVisible());
    await userEvent.click(card(canvas, "submitted"));
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(card(canvas, "approved")).toHaveFocus());
    await userEvent.click(canvas.getByRole("button", { name: "Sentinel review" }));
    await expect(
      opened(canvas, "Sentinel review").getByRole("combobox", { name: "Entered at" }),
    ).toHaveValue("");
    await userEvent.click(
      canvas.getByRole("button", { name: "Sentinel budget review: sentinel review." }),
    );
    const budget = await unfolded(canvas, "Sentinel budget review");
    await expect(
      budget.getByRole("combobox", { name: "Waits for" }).parentElement,
    ).toHaveTextContent("Sentinel documents");
    await expect(budget.queryByRole("button", { name: "Remove Sentinel submitted" })).toBeNull();
  },
};

/** Add milestone adds an empty one at the end, opened with focus on its name, ending nothing. */
export const AddMilestone: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Add milestone" }));
    const added = opened(canvas, "Unnamed milestone");
    await waitFor(() => expect(added.getByRole("textbox", { name: "Name" })).toHaveFocus());
    await expect(added.getByRole("combobox", { name: "Ends the case" })).toHaveValue("");
  },
};

const unreachable = {
  code: "never-applies",
  level: "blocking",
  message: "Sentinel no case can reach the approved milestone.",
  milestoneIds: ["approved"],
};

/** A finding about a milestone is a button that opens its card, and the card shows it too. */
export const FindingOpens: Story = {
  beforeEach: api(
    [
      [
        /POST .*\/process-check$/,
        () =>
          json(200, {
            findings: [unreachable],
            blocking: true,
            sentences: sentinelSentences(waiting),
            outcomes: sentinelOutcomes(waiting),
            changes: [],
            change_parts: [],
            checks_unavailable: null,
            starts_with: null,
            role_holders: {},
          }),
      ],
    ],
    { draft: waiting },
  ),
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: unreachable.message }));
    const fields = opened(canvas, "Sentinel approved");
    await waitFor(() => expect(fields.getByRole("textbox", { name: "Name" })).toHaveFocus());
    // In the report and in the card; the status says it after how many block.
    await expect(canvas.getAllByText(unreachable.message)).toHaveLength(2);
  },
};

/** The purchase request with the budget review's Approve setting a condition that holds Submitted. */
const holding: ProcessDefinition = {
  ...purchaseDefinition,
  requirements: purchaseDefinition.requirements.map((r) =>
    r.id === "budget"
      ? {
          ...r,
          outcomes: [
            {
              name: "Approve",
              effect: "satisfies_with_condition",
              condition: {
                text: "Sentinel hint",
                owner: { role: "Finance" },
                verifier: { role: "Finance" },
                blocks: { milestone: "submitted" },
              },
            },
            { name: "Reject", effect: "rejects" },
          ],
        }
      : r,
  ),
};

/**
 * Removing a milestone an outcome condition holds moves the condition to Closing the case, said
 * in one clause with the removal, which reads true after "Undone:" as well; Undo brings the
 * milestone back into the condition (quality web-14, B-5).
 */
export const RemoveHeldMilestone: Story = {
  beforeEach: api([], { draft: holding }),
  decorators: [withShell, withToaster],
  play: async ({ canvas }) => {
    const notices = within(document.body);
    const said = "Removed Sentinel submitted and moved 1 condition to Closing the case";
    await waitFor(() => expect(card(canvas, "submitted")).toBeVisible());
    await userEvent.click(card(canvas, "submitted"));
    await userEvent.click(canvas.getByRole("button", { name: "Remove" }));
    const removed = await notices.findByRole("dialog", { name: said });
    await userEvent.click(within(removed).getByRole("button", { name: "Undo" }));
    await expect(await notices.findByRole("dialog", { name: `Undone: ${said}` })).toBeVisible();
    await userEvent.click(
      canvas.getByRole("button", { name: "Sentinel budget review: sentinel review." }),
    );
    const budget = await unfolded(canvas, "Sentinel budget review");
    await userEvent.click(budget.getByRole("button", { name: /Outcomes/ }));
    const condition = within(
      await canvas.findByRole("group", { name: "The condition of Approve" }),
    );
    await expect(
      condition.getByRole("combobox", { name: "Until it is met, it holds" }),
    ).toHaveValue("submitted");
  },
};
