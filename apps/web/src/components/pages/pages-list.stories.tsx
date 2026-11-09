import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { type PageListItem, pageList } from "@/lib/pages";
import { failure, json } from "@/testing/fixtures";
import {
  CASE_ID,
  caseQueries,
  mockApi,
  openMenu,
  PROJECT_ID,
  page,
  people,
  session,
} from "@/testing/stories";
import { PagesList } from "./pages-list";

const row = (n: number, fields: Partial<PageListItem> = {}): PageListItem => ({
  id: `0190a000-0000-7000-8000-00000000b00${n}`,
  project_id: PROJECT_ID,
  case_id: CASE_ID,
  kind: "determination",
  title: `Sentinel page ${n}`,
  outline_id: null,
  head_revision_id: `0190a000-0000-7000-8000-00000000c00${n}`,
  head_number: 1,
  writer_actor_id: null,
  writer_until: null,
  ready_to_freeze_at: null,
  document_id: null,
  frozen_version_id: null,
  frozen_version_number: null,
  frozen_revision_id: null,
  archived_at: null,
  created_at: "2026-10-15T09:00:00.000Z",
  updated_at: "2026-10-15T09:00:00.000Z",
  created_by_actor_id: people.ada.id,
  ...fields,
});

const listKey = pageList({ project_id: PROJECT_ID, case_id: CASE_ID }).queryKey;
const writer = session(people.ada, {
  organization: [],
  projects: { [PROJECT_ID]: ["project.read", "project.write"] },
});

const meta = {
  title: "Pages/List",
  component: PagesList,
  args: { at: { project_id: PROJECT_ID, case_id: CASE_ID } },
  parameters: {
    queries: [...caseQueries(), [keys.session(), writer], [listKey, page([])]],
  },
} satisfies Meta<typeof PagesList>;
export default meta;
type Story = StoryObj<typeof meta>;

/** No pages yet: what a page is for, and New page. */
export const Empty: Story = {
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/No pages yet/)).toBeVisible();
    await expect(canvas.getByRole("button", { name: "New page" })).toBeVisible();
  },
};

/** Pages at the list's density: one someone else is editing, one frozen, one changed since. */
export const Listed: Story = {
  parameters: {
    queries: [
      ...caseQueries(),
      [keys.session(), writer],
      [
        listKey,
        page([
          row(1, { writer_actor_id: people.rowan.id, writer_until: "2026-10-15T10:10:00.000Z" }),
          row(2, {
            kind: "memo",
            frozen_version_number: 1,
            frozen_revision_id: "0190a000-0000-7000-8000-00000000c002",
          }),
          row(3, { kind: "minutes", frozen_version_number: 2, frozen_revision_id: "x" }),
        ]),
      ],
    ],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel page 1")).toBeVisible();
    await expect(canvas.getByText(/is editing/)).toBeVisible();
    await expect(canvas.getByText("Frozen as version 1")).toBeVisible();
    await expect(canvas.getByText("Changed since version 2")).toBeVisible();
  },
};

/** A reader who may not write sees the pages and no New page. */
export const ReadOnly: Story = {
  parameters: {
    queries: [...caseQueries(), [keys.session(), session()], [listKey, page([row(1)])]],
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Sentinel page 1")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "New page" })).toBeNull();
  },
};

/** New page refused: the server's sentence under New page, which may be pressed again. */
export const NewPageRefused: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST \/api\/v1\/.*\/pages$/,
        () => json(422, failure("refused", "Sentinel the case is closed to new pages.")),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole("button", { name: "New page" }));
    await userEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Memo" }));
    await expect(
      await canvas.findByText("Sentinel the case is closed to new pages."),
    ).toBeVisible();
    await expect(canvas.getByRole("button", { name: "New page" })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
  },
};
