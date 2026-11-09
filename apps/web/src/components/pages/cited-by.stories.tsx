import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { citedByOptions } from "@/lib/pages";
import { json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  grants,
  mockApi,
  PROJECT_ID,
  people,
  projectsQuery,
} from "@/testing/stories";
import { CitedBy, CitedByCount } from "./cited-by";

const TARGET = "0190a000-0000-7000-8000-00000000d001";
const citedKey = citedByOptions("policy_version", TARGET).queryKey;
/** One page of Cited by as the cache holds it. */
const cited = (first: object) => ({ pages: [first], pageParams: [undefined] });

const citation = (n: number, kind: "page_revision" | "comment_version" | "case_history") => ({
  reference_id: `0190a000-0000-7000-8000-00000000d10${n}`,
  source_kind: kind,
  source_id: `0190a000-0000-7000-8000-00000000d20${n}`,
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  record_id: null,
  page_id: kind === "page_revision" ? "0190a000-0000-7000-8000-00000000d301" : null,
  page_title: kind === "page_revision" ? "Risk determination" : null,
  case_number: 4,
  comment_id: kind === "comment_version" ? "0190a000-0000-7000-8000-00000000d401" : null,
  target_version: 3,
  target_start: 0,
  target_end: 18,
  sentence: `Sentinel citing sentence ${n}.`,
  created_at: "2026-10-15T09:00:00.000Z",
  created_by_actor_id: people.rowan.id,
});

const meta = {
  title: "Pages/Cited by",
  component: CitedBy,
  args: { kind: "policy_version", id: TARGET },
  parameters: {
    queries: [
      ...caseQueries(),
      projectsQuery(),
      [citedKey, cited({ items: [], next_cursor: null, total: 0 })],
    ],
  },
} satisfies Meta<typeof CitedBy>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing cites it: the count shows nothing, and says so. */
export const Empty: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Nothing cites this yet.")).toBeVisible();
  },
};

/** Each citing sentence with its page, comment, or reason, who wrote it, and when; the count first. */
export const Listed: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      projectsQuery(),
      [
        citedKey,
        cited({
          items: [
            citation(1, "page_revision"),
            citation(2, "comment_version"),
            citation(3, "case_history"),
          ],
          next_cursor: null,
          total: 3,
        }),
      ],
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel citing sentence 1.")).toBeVisible();
    await expect(canvas.getByText("3")).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Risk determination, Case 4" })).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Reason, Case 4" })).toBeVisible();
  },
};

/** A reader who sees several Projects reads which one each case is in, as every surface names it. */
export const ListedAcrossProjects: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      projectsQuery(grants),
      [citedKey, cited({ items: [citation(1, "page_revision")], next_cursor: null, total: 1 })],
    ],
  },
  play: async ({ canvas }) => {
    await expect(
      await canvas.findByRole("link", { name: "Risk determination, Case 4 in Purchasing" }),
    ).toBeVisible();
  },
};

const DECISION = "0190a000-0000-7000-8000-00000000d501";

/** On a decision's record, Cited by folds under its count, opened to the citing sentences. */
export const OnADecision: Story = {
  render: () => <CitedByCount id={DECISION} />,
  parameters: {
    queries: [
      ...caseQueries(),
      projectsQuery(),
      [
        citedByOptions("decision", DECISION).queryKey,
        cited({ items: [citation(4, "page_revision")], next_cursor: null, total: 1 }),
      ],
    ],
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "Cited by 1" }));
    await expect(await canvas.findByText("Sentinel citing sentence 4.")).toBeVisible();
  },
};

/** Past its first page, Cited by says its whole count and reads the rest with Show more. */
export const CitedByShowsMore: Story = {
  parameters: { queries: [...caseQueries(), projectsQuery()] },
  beforeEach: () =>
    mockApi([
      [
        /GET \/api\/v1\/cited-by\?/,
        (request) =>
          new URL(request.url).searchParams.get("cursor") === "next"
            ? json(200, { items: [citation(3, "case_history")], next_cursor: null, total: 3 })
            : json(200, {
                items: [citation(1, "page_revision"), citation(2, "comment_version")],
                next_cursor: "next",
                total: 3,
              }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await expect(await canvas.findByText("Sentinel citing sentence 1.")).toBeVisible();
    await expect(canvas.getByText("3")).toBeVisible();
    await expect(canvas.queryByText("Sentinel citing sentence 3.")).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Show more" }));
    await expect(await canvas.findByText("Sentinel citing sentence 3.")).toBeVisible();
    await waitFor(() => expect(canvas.queryByRole("button", { name: "Show more" })).toBeNull());
  },
};
