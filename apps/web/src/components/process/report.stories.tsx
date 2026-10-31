import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { Findings as FindingList, ProcessReport } from "./report";

const findings = (
  [
    ["unknown-reference", "Sentinel first."],
    ["rule-gap", "Sentinel second."],
    ["mandatory-holds", "Sentinel third."],
  ] as const
).map(([code, message], n) => ({
  code,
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
    await expect(canvas.queryByText(/blocking|unknown-reference/)).toBeNull();
  },
};

/** A report with nothing in it says so. */
export const NoFindings: Story = {
  args: { report: { findings: [], blocking: false } },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No findings.")).toBeVisible();
  },
};

/**
 * A finding that is a button, at touch height on a phone, keeps its marker on its first line
 * (AUT-X4): the item is a row whose marker sits beside the button, not on a line above it.
 */
export const ButtonFindingMarker: StoryObj = {
  globals: { viewport: { value: "phone" } },
  render: () => (
    <FindingList
      findings={[{ message: "Sentinel a finding to act on." }]}
      actionOf={() => () => {}}
    />
  ),
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", { name: "Sentinel a finding to act on." });
    const item = canvas.getByRole("listitem");
    await expect(getComputedStyle(item).display).toBe("flex");
    const mark = item.firstElementChild as HTMLElement;
    await expect(mark.getBoundingClientRect().width).toBeGreaterThan(0);
    // The mark is on the button's first line, not above it.
    await expect(mark.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      button.getBoundingClientRect().top,
    );
    // Marker and button share the item's one row, so the item is no taller than the button.
    await expect(item.getBoundingClientRect().height).toBe(button.getBoundingClientRect().height);
  },
};
