import type { CaseListItem } from "@ofrecord/schemas";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn } from "storybook/test";
import { CaseList, CaseListSkeleton } from "./case-list";

const row = (n: number, fields: Partial<CaseListItem> = {}): CaseListItem => ({
  id: `0190a000-0000-7000-8000-0000000c0${String(n).padStart(3, "0")}`,
  project_id: "0190a000-0000-7000-8000-0000000000aa",
  process_id: "0190a000-0000-7000-8000-0000000000bb",
  process_version_id: "0190a000-0000-7000-8000-0000000000cc",
  record_id: "0190a000-0000-7000-8000-0000000000dd",
  intake_form_response_id: null,
  number: n,
  version: 1,
  final_state: null,
  started_at: "2026-09-26T09:00:00.000Z",
  ended_at: null,
  created_at: "2026-09-26T09:00:00.000Z",
  updated_at: "2026-09-26T09:00:00.000Z",
  created_by_actor_id: "0190a000-0000-7000-8000-0000000000e2",
  title: `Sentinel case title ${n}`,
  process_name: "Purchase request",
  summary: { active_stages: [], open_requirements: [], overdue: false },
  ...fields,
});

const rows = [
  row(14),
  row(13, { final_state: "approved" }),
  row(12, { final_state: "rejected" }),
  row(11, { final_state: "closed" }),
];

const meta = {
  title: "Case list",
  component: CaseList,
  args: { projectSlug: "purchasing", rows },
} satisfies Meta<typeof CaseList>;
export default meta;
type Story = StoryObj<typeof meta>;

/** One process: its column is left out, and every state reads as a badge. */
export const Rows: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("list", { name: "Cases" })).toBeVisible();
    for (const state of ["Active", "Approved", "Rejected", "Closed"]) {
      await expect(canvas.getByText(state)).toBeVisible();
    }
    await expect(canvas.queryByText("Purchase request")).toBeNull();
  },
};

export const SeveralProcesses: Story = {
  name: "Several processes",
  args: {
    rows: [
      ...rows,
      row(10, { process_id: "0190a000-0000-7000-8000-0000000000b2", process_name: "Grant" }),
    ],
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Grant")).toBeVisible();
  },
};

export const MoreToShow: Story = {
  name: "More to show",
  args: { more: { loading: false, load: fn() } },
  play: async ({ canvas, args, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await expect(args.more?.load).toHaveBeenCalled();
  },
};

export const Empty: Story = {
  args: { rows: [] },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No cases yet")).toBeVisible();
  },
};

export const Loading: StoryObj = { render: () => <CaseListSkeleton /> };
