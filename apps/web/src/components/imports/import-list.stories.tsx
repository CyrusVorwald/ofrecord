import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import { type ImportJob, type ImportSummary, importList } from "@/lib/imports";
import { keys } from "@/lib/keys";
import { json } from "@/testing/fixtures";
import { rowStandardStories } from "@/testing/rows";
import {
  caseQueries,
  commenter,
  mockApi,
  objectRow,
  people,
  phone,
  withToaster,
} from "@/testing/stories";
import { ImportList } from "./import-list";

const object = objectRow({ name: "Party", plural_name: "Parties", slug: "party" });
const params = { projectSlug: "purchasing", objectSlug: "party" };
const names = { one: "Party", many: "Parties" };

const summary = (n: number, patch: Partial<ImportSummary>): ImportSummary => ({
  id: `0190a000-0000-7000-8000-00000000f1${String(n).padStart(2, "0")}`,
  file_name: "parties.csv",
  status: "applied",
  row_count: 3,
  counts: { create: 2, update: 0, skip: 1 },
  created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
  created_by_actor_id: people.ada.id,
  applied_at: new Date(Date.now() - 4 * 60_000).toISOString(),
  applied_by_actor_id: people.ada.id,
  undo_until: new Date(Date.now() + 23 * 3_600_000).toISOString(),
  undone_at: null,
  undone_by_actor_id: null,
  applying_at: null,
  undoing_at: null,
  project_id: object.project_id,
  ...patch,
});

/** An import as `get-import` and its writes answer it, for a mocked write's answer. */
const answered = (item: ImportSummary): ImportJob => ({
  ...item,
  project_id: object.project_id,
  object_id: object.id,
  counts: { ...(item.counts ?? { create: 0, update: 0, skip: 0 }), left_empty: 0 },
  columns: [],
  attributes: [],
  match_attribute: null,
  match_by: null,
  on_match: "skip",
  plan_version: 0,
  possible_duplicates: null,
  rows: [],
  values: [],
  value_totals: [],
  discarded_at: null,
  discarded_by_actor_id: null,
  apply_error: null,
  undo_error: null,
  kept: null,
  defaults_left_out: [],
  too_large: null,
});

const listed = (items: ImportSummary[]) => [
  ...caseQueries(),
  [keys.session(), commenter()],
  [
    importList.infiniteListOptions({ object_id: object.id }).queryKey,
    { pages: [{ items, next_cursor: null }], pageParams: [undefined] },
  ],
];

const three = [
  summary(1, {}),
  summary(2, {
    file_name: "pantries.csv",
    status: "undone",
    undone_at: new Date(Date.now() - 60 * 60_000).toISOString(),
    undone_by_actor_id: people.ada.id,
  }),
  summary(3, {
    file_name: "draft.csv",
    status: "draft",
    counts: null,
    applied_at: null,
    applied_by_actor_id: null,
    undo_until: null,
  }),
];

const meta = {
  title: "Records/Import list",
  component: ImportList,
  args: { objectId: object.id, names, params },
  parameters: { queries: listed(three) },
} satisfies Meta<typeof ImportList>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Each import with what it did, who and when, a link to its page, and Undo only while its day
 * lasts (records-lists RL-6): a draft left at its mapping is listed, so it is found again.
 */
export const Imports: Story = {
  play: async ({ canvas }) => {
    const rows = canvas.getAllByRole("listitem");
    await expect(rows).toHaveLength(3);
    const first = within(rows[0] as HTMLElement);
    await expect(first.getByRole("link", { name: "parties.csv" })).toHaveAttribute(
      "href",
      `/projects/purchasing/objects/party/imports/${three[0]?.id}`,
    );
    await expect(first.getByText(/^2 created · 1 skipped · 3 rows · /)).toBeVisible();
    await expect(first.getByRole("button", { name: "Undo import" })).toBeEnabled();
    await expect(
      within(rows[1] as HTMLElement).getByText(/^Undone: 2 created taken back · 3 rows · /),
    ).toBeVisible();
    await expect(
      within(rows[2] as HTMLElement).getByText(/^Not imported · 3 rows · /),
    ).toBeVisible();
    await expect(canvas.getAllByRole("button", { name: "Undo import" })).toHaveLength(1);
  },
};

/**
 * Undo is server-confirmed: "Sending" on its button until the answer, then the row says Undone and
 * focus is on the row's file, its button gone (review S5).
 */
export const Undoing: Story = {
  beforeEach: () =>
    mockApi([
      [
        /POST .*\/imports\/.*\/undo$/,
        async () => {
          await new Promise((done) => setTimeout(done, 300));
          return json(
            200,
            answered(
              summary(1, {
                status: "undone",
                undone_at: new Date().toISOString(),
                undone_by_actor_id: people.ada.id,
              }),
            ),
          );
        },
      ],
      [
        /GET .*\/objects\/.*\/imports/,
        () =>
          json(200, {
            items: [
              summary(1, {
                status: "undone",
                undone_at: new Date().toISOString(),
                undone_by_actor_id: people.ada.id,
              }),
              ...three.slice(1),
            ],
            next_cursor: null,
          }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    const undo = canvas.getByRole("button", { name: "Undo import" });
    await userEvent.click(undo);
    await expect(undo).toHaveAttribute("aria-busy", "true");
    await waitFor(() => expect(canvas.getAllByText(/^Undone: /)).toHaveLength(2));
    await expect(canvas.queryByRole("button", { name: "Undo import" })).toBeNull();
    await waitFor(() => expect(canvas.getByRole("link", { name: "parties.csv" })).toHaveFocus());
  },
};

/** No import yet. */
export const Empty: Story = {
  parameters: { queries: listed([]) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No parties have been imported yet.")).toBeVisible();
  },
};

/** On a phone the row stacks, and Undo keeps its touch size. */
export const OnAPhone: Story = {
  globals: phone,
  play: async ({ canvas }) => {
    const undo = canvas.getByRole("button", { name: "Undo import" });
    await expect(undo.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  },
};

/**
 * A draft is discarded from its row at once, focus on the next row, and the toast's Undo brings it
 * back (owner decision b).
 */
export const Discard: Story = {
  decorators: [withToaster],
  beforeEach: () => {
    let discarded = false;
    mockApi([
      [
        /POST .*\/imports\/.*\/discard$/,
        () => {
          discarded = true;
          return json(200, {
            ...answered(three[2] as ImportSummary),
            discarded_at: new Date().toISOString(),
            discarded_by_actor_id: people.ada.id,
          });
        },
      ],
      [
        /POST .*\/imports\/.*\/restore$/,
        () => {
          discarded = false;
          return json(200, answered(three[2] as ImportSummary));
        },
      ],
      [
        /GET .*\/objects\/.*\/imports/,
        () => json(200, { items: discarded ? three.slice(0, 2) : three, next_cursor: null }),
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Discard draft.csv" }));
    await waitFor(() => expect(canvas.queryByRole("link", { name: "draft.csv" })).toBeNull());
    await waitFor(() => expect(canvas.getByRole("link", { name: "pantries.csv" })).toHaveFocus());
    const toast = await within(
      within(document.body).getByRole("region", { name: "Notifications" }),
    ).findByRole("dialog", { name: "Discarded draft.csv" });
    await userEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await expect(await canvas.findByRole("link", { name: "draft.csv" })).toBeVisible();
  },
};

/** Each row keeps the row standard at 1440 and 390 (VS-1, VS-2). */
const rowStandard = rowStandardStories("Imports", { lines: "two" }, "li");
export const RowStandardWide: Story = rowStandard.wide;
export const RowStandardPhone: Story = rowStandard.phone;
