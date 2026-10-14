import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { type DraftSummary, openDrafts } from "@/lib/act-drafts";
import { keys } from "@/lib/keys";
import { CASE_ID, PROJECT_ID, people, session, withShell } from "@/testing/stories";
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
  url: "",
  created_at: new Date(Date.now() - n * 3_600_000).toISOString(),
  ...fields,
});

const queries = (items: DraftSummary[]) => [
  [openDrafts.queryKey, { items }],
  [keys.session(), session(people.ada, { organization: [], projects: {} })],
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
 * My work's Drafts group: its count, then each Draft as a two-line row, what sending does over who
 * drafted it in words, with no control at rest or under the pointer, each a link to its page.
 */
export const Rows: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Drafts 2" })).toBeVisible();
    const list = within(canvas.getByRole("list", { name: "Drafts" }));
    const links = list.getAllByRole("link");
    await expect(links.map((l) => l.textContent)).toEqual([
      "Sentinel draft 1.Drafted in Claude Code1h",
      "Sentinel draft 2.Drafted in Claude Code, edited by you · The case changed since2h",
    ]);
    await expect(list.queryAllByRole("button")).toEqual([]);
  },
};

/** With none open, the group is not drawn at all. */
export const None: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await expect(canvas.queryByRole("heading", { name: /Drafts/ })).toBeNull();
  },
};
