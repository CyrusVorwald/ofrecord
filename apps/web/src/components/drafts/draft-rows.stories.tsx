import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { type DraftSummary, openDrafts } from "@/lib/act-drafts";
import { keys } from "@/lib/keys";
import { rowStandardStories } from "@/testing/rows";
import {
  CASE_ID,
  grants,
  PROJECT_ID,
  people,
  projectsQuery,
  session,
  withShell,
} from "@/testing/stories";
import { DraftsGroup } from "./draft-rows";

const row = (n: number, fields: Partial<DraftSummary> = {}): DraftSummary => ({
  id: `0190a000-0000-7000-8000-0000000000e${n}`,
  operation: "create-comment",
  status: "open",
  confirmation: `Sentinel draft ${n}.`,
  why: ["text"],
  drafted_via: "mcp:claude-code",
  drafted_by: "Claude Code",
  edited: false,
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  subject: {
    kind: "case",
    id: CASE_ID,
    label: `Sentinel case ${n}`,
    project_slug: "purchasing",
    case_number: n,
    case_title: `Sentinel case ${n}`,
    requirement_id: null,
    requirement_name: null,
    object_slug: null,
  },
  url: "",
  created_at: new Date(Date.now() - n * 3_600_000).toISOString(),
  ...fields,
});

const queries = (items: DraftSummary[]) => [
  [openDrafts.queryKey, { items }],
  [keys.session(), session(people.ada, { organization: [], projects: {} })],
  projectsQuery(grants),
];

const meta = {
  title: "Drafts/My work's drafts",
  component: DraftsGroup,
  parameters: {
    layout: "fullscreen",
    queries: queries([row(1), row(2, { edited: true, status: "stale" })]),
  },
  decorators: [withShell],
} satisfies Meta<typeof DraftsGroup>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * My work's Drafts group: its count, then each Draft as a two-line row, what it acts on, led by
 * the case's Project key and number as every row of My work is, over what sending does and who
 * drafted it in words, with no control at rest or under the pointer, each a link to its page.
 */
export const Rows: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Drafts 2" })).toBeVisible();
    const list = within(canvas.getByRole("list", { name: "Drafts" }));
    const links = list.getAllByRole("link");
    await expect(links.map((l) => l.textContent)).toEqual([
      "PURCase 1 in PurchasingSentinel case 1Sentinel draft 1. · Drafted in Claude Code1h",
      "PURCase 2 in PurchasingSentinel case 2Sentinel draft 2. · Drafted in Claude Code, edited by you · The case changed since2h",
    ]);
    await expect(list.queryAllByRole("button")).toEqual([]);
  },
};

/** A record's Draft names the record; one about nothing named reads as what sending does. */
export const Subjects: Story = {
  parameters: {
    queries: queries([
      row(1, {
        operation: "update-record",
        case_id: null,
        subject: {
          kind: "record",
          id: "r1",
          label: "Northwind Traders",
          project_slug: "purchasing",
          case_number: null,
          case_title: null,
          requirement_id: null,
          requirement_name: null,
          object_slug: "vendors",
        },
        confirmation: "Change the record's values. Earlier values are kept.",
      }),
      row(2, { subject: null, case_id: null, confirmation: "Invite Riley Requester." }),
    ]),
  },
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Drafts" }));
    await expect(list.getAllByRole("link").map((l) => l.textContent)).toEqual([
      "Northwind TradersChange the record's values. Earlier values are kept. · Drafted in Claude Code1h",
      "Invite Riley Requester.Drafted in Claude Code2h",
    ]);
  },
};

/** A decision opens in its case's own decision panel, prefilled, not on a page of its own. */
export const DecisionOpensTheCase: Story = {
  parameters: {
    queries: queries([
      row(1, {
        operation: "decide",
        confirmation: "Approve ends Case 1 as approved.",
        subject: {
          kind: "case",
          id: CASE_ID,
          label: "Laptop refresh",
          project_slug: "purchasing",
          case_number: 1,
          case_title: "Laptop refresh",
          requirement_id: "approval",
          requirement_name: "Approval",
          object_slug: null,
        },
      }),
    ]),
  },
  play: async ({ canvas }) => {
    const link = within(canvas.getByRole("list", { name: "Drafts" })).getByRole("link");
    await expect(link.getAttribute("href")).toBe(
      `/projects/purchasing/cases/${CASE_ID}?requirement=approval&draft=0190a000-0000-7000-8000-0000000000e1`,
    );
  },
};

/** With none open, the group is not drawn at all. */
export const None: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("heading", { name: /Drafts/ })).toBeNull();
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories("Drafts", { lines: "two" });
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
