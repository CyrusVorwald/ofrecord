import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { keys } from "@/lib/keys";
import type { PageRevision } from "@/lib/pages";
import { CASE_ID, caseQueries, PROJECT_ID, page, people } from "@/testing/stories";
import { PageHistory } from "./page-history";

const PAGE_ID = "0190a000-0000-7000-8000-00000000e001";
const rev = (n: number, fields: Partial<PageRevision> = {}): PageRevision => ({
  id: `0190a000-0000-7000-8000-00000000e10${n}`,
  page_id: PAGE_ID,
  number: n,
  base_revision_id: null,
  restored_from_revision_id: null,
  restored_from_number: null,
  text_hash: "a".repeat(64),
  previous_hash: n === 1 ? "" : "b".repeat(64),
  hash: "c".repeat(64),
  draft_id: null,
  frozen_version_number: null,
  channel: "web",
  created_at: `2026-10-15T0${n}:00:00.000Z`,
  created_by_actor_id: n === 2 ? people.rowan.id : people.ada.id,
  content: { type: "doc", content: [] },
  spans: [],
  changes: [
    {
      block_id: "p1",
      change: "changed",
      segments: [
        { op: "equal", text: "Sentinel the vendor gave " },
        { op: "delete", text: "one" },
        { op: "insert", text: "two" },
        { op: "equal", text: " quotes." },
      ],
    },
  ],
  ...fields,
});
const revisions = [
  rev(3, { restored_from_number: 1, restored_from_revision_id: rev(1).id }),
  rev(2, { draft_id: "0190a000-0000-7000-8000-00000000e201", frozen_version_number: 1 }),
  rev(1),
];
const at = { project_id: PROJECT_ID, case_id: CASE_ID };

const meta = {
  title: "Pages/History",
  component: PageHistory,
  args: {
    at,
    pageId: PAGE_ID,
    headId: rev(3).id,
    mayRestore: true,
    restoring: { isPending: false },
    onRestore: () => {},
  },
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.pageRevisions(CASE_ID, PAGE_ID), page(revisions)],
      ...revisions.map((r) => [keys.pageRevision(CASE_ID, PAGE_ID, r.id), r] as const),
    ],
  },
} satisfies Meta<typeof PageHistory>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Every revision with who and when, under its day as Linear's history groups; the newest shown,
 * what it changed word by word.
 */
export const Listed: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/Restored revision 1/)).toBeVisible();
    await expect(canvas.getByRole("heading", { name: "15 October 2026" })).toBeVisible();
    await expect(canvas.getByText(/From a suggestion/)).toBeVisible();
    await expect(canvas.getByText(/Frozen as version 1/)).toBeVisible();
    await expect(canvas.getByText("two")).toBeVisible();
  },
};

/** An earlier revision chosen offers Restore. */
export const Earlier: Story = {
  play: async ({ canvas }) => {
    await userEvent.click(await canvas.findByRole("button", { name: /^Revision 1/ }));
    await expect(await canvas.findByRole("button", { name: "Restore revision 1" })).toBeVisible();
  },
};
