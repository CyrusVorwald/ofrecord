import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { ProcessReport } from "./report";

const findings = ["Sentinel first.", "Sentinel second.", "Sentinel third."].map((message, n) => ({
  code: `finding-${n}`,
  level: n === 0 ? ("blocking" as const) : ("ok" as const),
  message,
}));

const meta = {
  title: "Process/Report",
  component: ProcessReport,
  args: { report: { findings, blocking: true }, headingLevel: 3 },
} satisfies Meta<typeof ProcessReport>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each finding's message in the server's order, and nothing of its level or code. */
export const Findings: Story = {
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { name: "Verification report", level: 3 }),
    ).toBeVisible();
    await expect(canvas.getAllByRole("listitem").map((item) => item.textContent)).toEqual(
      findings.map((f) => f.message),
    );
    await expect(canvas.queryByText(/blocking|finding-/)).toBeNull();
  },
};

/** A report with nothing in it says so. */
export const NoFindings: Story = {
  args: { report: { findings: [], blocking: false } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No findings.")).toBeVisible();
  },
};
