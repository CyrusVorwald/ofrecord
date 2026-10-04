import { requirementStatuses } from "@ofrecord/schemas/evaluation";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { requirementStatusLabels } from "@/lib/format";
import { requirement, storyCase } from "@/testing/stories";
import { RequirementList } from "./requirement-list";

const evaluation = storyCase().evaluation;

const meta = {
  title: "Case/Requirements",
  component: RequirementList,
  args: {
    evaluation: {
      ...evaluation,
      requirements: requirementStatuses.map((status) =>
        requirement({ id: status, name: `Requirement ${status}`, status }),
      ),
      waitingOnYou: [],
    },
  },
} satisfies Meta<typeof RequirementList>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A row in every status the engine gives, each with its label and the engine's sentence. */
export const EveryStatus: Story = {
  name: "Every status",
  play: async ({ canvas }) => {
    const rows = canvas.getAllByRole("link");
    await expect(rows).toHaveLength(requirementStatuses.length);
    for (const [index, status] of requirementStatuses.entries()) {
      const row = within(rows[index] as HTMLElement);
      await expect(row.getByText(requirementStatusLabels[status], { exact: true })).toBeVisible();
      await expect(row.getByText(`Sentinel Requirement ${status} explanation.`)).toBeVisible();
    }
  },
};

/** What waits on the reader carries the one accent; an overdue row says so. */
export const WaitingOnYouAndOverdue: Story = {
  name: "Waiting on you, overdue",
  args: { evaluation },
  play: async ({ canvas }) => {
    const row = canvas.getByRole("link", { name: /^Budget review/ });
    await expect(row).toHaveTextContent("Waiting on you");
    await expect(row).toHaveTextContent("Overdue");
    // Waiting on you says the row is open; no status badge beside it.
    await expect(row).not.toHaveTextContent("Open");
    await expect(canvas.getAllByText("Waiting on you")).toHaveLength(1);
  },
};

/** The open row is marked; the list is one tab stop that arrow keys move through. */
export const Selected: Story = {
  parameters: { url: "/?requirement=open" },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("link", { current: "page" })).toHaveTextContent(
      "Requirement open",
    );
    const rows = canvas.getAllByRole("link");
    await expect(rows.filter((row) => row.tabIndex === 0)).toHaveLength(1);
    (rows[0] as HTMLElement).focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(rows[1]).toHaveFocus();
  },
};
