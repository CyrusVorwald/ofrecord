import { requirementStatuses } from "@ofrecord/schemas";
import { finalStates } from "@ofrecord/schemas/lists";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { CaseStateBadge, Overdue, RequirementStatusBadge, WaitingOnYou } from "./status";

const meta = { title: "Status" } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each colour means one thing. A status is a glyph beside its name in plain text, never a badge;
 * only what waits on the reader stands out, in the brand.
 */
const tone = (label: HTMLElement) =>
  label.dataset.slot === "badge" ? `badge ${label.dataset.variant}` : label.dataset.tone;

/** Every requirement status, by its label and its one tone. */
export const RequirementStatuses: Story = {
  name: "Requirement statuses",
  render: () => (
    <ul className="flex flex-col items-start gap-2 p-4">
      {requirementStatuses.map((status) => (
        <li key={status}>
          <RequirementStatusBadge status={status} />
        </li>
      ))}
    </ul>
  ),
  play: async ({ canvas }) => {
    const shown = canvas.getAllByRole("listitem").map((item) => {
      const label = item.firstElementChild as HTMLElement;
      return [label.textContent, tone(label)];
    });
    await expect(shown).toEqual([
      ["Not applicable", "quiet"],
      ["Blocked", "quiet"],
      ["Open", "neutral"],
      ["Satisfied", "success"],
      ["Waived", "neutral"],
      ["Vetoed", "destructive"],
      ["Needs reconfirmation", "warning"],
      ["No longer applies", "quiet"],
      ["Ended", "neutral"],
    ]);
  },
};

/** A case in progress, and each way it ends, with the marks a list row carries. */
export const CaseStates: Story = {
  name: "Case states and marks",
  render: () => (
    <ul className="flex flex-col items-start gap-2 p-4">
      {[null, ...finalStates].map((state) => (
        <li key={state ?? "active"}>
          <CaseStateBadge state={state} />
        </li>
      ))}
      <li>
        <Overdue />
      </li>
      <li>
        <WaitingOnYou />
      </li>
    </ul>
  ),
  play: async ({ canvas }) => {
    const shown = canvas.getAllByRole("listitem").map((item) => {
      const label = item.firstElementChild as HTMLElement;
      return [label.textContent, tone(label)];
    });
    await expect(shown).toEqual([
      ["Active", "neutral"],
      ["Approved", "success"],
      ["Closed", "neutral"],
      ["Rejected", "destructive"],
      ["Overdue", "warning"],
      ["Waiting on you", "badge brand"],
    ]);
  },
};
