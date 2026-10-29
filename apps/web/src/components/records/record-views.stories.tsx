import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { attributeList, views } from "@/lib/tables";
import { json } from "@/testing/fixtures";
import {
  listQueries,
  mockApi,
  objectRow,
  openFieldEditor,
  PROJECT_ID,
  page,
  viewRow,
  wide,
} from "@/testing/stories";
import { type RecordListState, RecordViewsBar } from "./record-views";

const object = objectRow();
const large = viewRow({
  id: "0190a000-0000-7000-8000-00000000e004",
  name: "Sentinel large requests",
  target: "records",
  object_id: object.id,
  definition: {
    ...viewRow({ id: "x", name: "x" }).definition,
    filter: {
      field: "attribute:01a14000-0000-7000-8000-00000000a001",
      op: "more_than",
      value: 1000,
    },
  },
});
const amount = {
  id: "01a14000-0000-7000-8000-00000000a001",
  project_id: PROJECT_ID,
  owner_kind: "object" as const,
  object_id: object.id,
  process_id: null,
  name: "Sentinel amount",
  slug: "amount",
  type: "currency" as const,
  is_required: true,
  is_unique: false,
  is_multi_value: false,
  is_builtin: false,
  default_value: null,
  config: { currency: "USD" },
  archived_at: null,
  created_at: "2026-09-01T00:00:00.000Z",
  updated_at: "2026-09-01T00:00:00.000Z",
};

const meta = {
  title: "Records/Views over records",
  component: RecordViewsBar,
  parameters: {
    layout: "padded",
    queries: [
      ...listQueries(),
      [
        views.listOptions({
          project_id: PROJECT_ID,
          target: "records",
          object_id: object.id,
          limit: 200,
        }).queryKey,
        page([large]),
      ],
      [attributeList({ object_id: object.id }).queryKey, page([amount])],
    ],
  },
  args: {
    projectId: PROJECT_ID,
    objectId: object.id,
    state: { viewId: null, filter: undefined },
    onChange: fn(),
    definition: { sort: "created", direction: "asc", group: "none", columns: [] },
  },
  render: function Render(args) {
    const [state, setState] = useState<RecordListState>(args.state);
    return (
      <RecordViewsBar
        {...args}
        state={state}
        onChange={(next) => {
          args.onChange(next);
          setState(next);
        }}
      />
    );
  },
} satisfies Meta<typeof RecordViewsBar>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * All and each saved View as tabs, each a link to its list (E-8); the View shown is the current
 * page, and its filter shows as its chip.
 */
export const SavedViews: Story = {
  name: "Saved views",
  globals: wide,
  args: { state: { viewId: large.id, filter: large.definition.filter } },
  play: async ({ canvas }) => {
    const nav = within(canvas.getByRole("navigation", { name: "Record views" }));
    const view = nav.getByRole("link", { name: "Sentinel large requests" });
    await expect(view).toHaveAttribute("aria-current", "page");
    await expect(view.getAttribute("href")).toContain(`view=${large.id}`);
    await expect(nav.getByRole("link", { name: "All" }).getAttribute("href")).not.toContain(
      "view=",
    );
    await expect(
      canvas.getByRole("button", { name: "Sentinel amount more than 1,000" }),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Save as new view" })).toBeNull();
  },
};

/**
 * A filter by an Attribute, then Save as new view, named beside its control, where Escape cancels
 * with focus back on Save as new view.
 */
export const FilterAndSave: Story = {
  name: "Filter and save",
  globals: wide,
  play: async ({ canvas, userEvent }) => {
    const form = await openFieldEditor(canvas, userEvent, "Sentinel amount");
    await userEvent.type(form.getByRole("spinbutton", { name: "Value" }), "500");
    await userEvent.click(form.getByRole("button", { name: "Apply" }));
    await expect(canvas.getByRole("button", { name: "Sentinel amount is 500" })).toBeVisible();
    const saveAs = canvas.getByRole("button", { name: "Save as new view" });
    await userEvent.click(saveAs);
    const name = await within(document.body).findByRole("textbox", { name: "Name" });
    await waitFor(() => expect(name).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(saveAs).toHaveFocus());
  },
};

/** A saved View shown with a filter changed from its own. */
const changedView = {
  state: {
    viewId: large.id,
    filter: {
      field: "attribute:01a14000-0000-7000-8000-00000000a001",
      op: "more_than",
      value: 5000,
    },
  },
} as const;
let updated: Record<string, unknown> | undefined;
/**
 * A saved View whose filter the reader changed offers Save changes beside Save as new view, for
 * whoever may change it; it sends the View's definition with the filter as shown (review B1).
 */
export const SaveChanges: Story = {
  name: "Save changes to a view",
  globals: wide,
  args: changedView,
  beforeEach: () => {
    updated = undefined;
    return mockApi([
      [
        /PATCH .*\/views\/[^/]+$/,
        (_, body) => {
          updated = body as Record<string, unknown>;
          return json(200, { ...large, definition: (body as { definition: unknown }).definition });
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("button", { name: "Save as new view" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(updated).toMatchObject({
        definition: {
          filter: {
            field: "attribute:01a14000-0000-7000-8000-00000000a001",
            op: "more_than",
            value: 5000,
          },
        },
      }),
    );
  },
};

/** An empty name is said at the field, which keeps focus; nothing is sent. */
export const Unnamed: Story = {
  name: "Save as new view without a name",
  globals: wide,
  args: changedView,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Save as new view" }));
    const name = await within(document.body).findByRole("textbox", { name: "Name" });
    await userEvent.click(within(document.body).getByRole("button", { name: "Save view" }));
    await waitFor(() => expect(name).toHaveFocus());
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(name).toHaveAccessibleDescription("Name the view to save it.");
  },
};
