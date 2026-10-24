import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import {
  FORM_ID,
  formQueries,
  formVersion,
  keepDraft,
  mockApi,
  purchasing,
  session,
  withShell,
} from "@/testing/stories";
import { FormPage } from "./form-page";

const meta = {
  title: "Forms/Form page",
  component: FormPage,
  args: { project: purchasing(), slug: "purchase-request" },
  parameters: { layout: "fullscreen", queries: formQueries() },
  // The reader's own draft is read through the API: none unless a story keeps one.
  beforeEach: () => mockApi([]),
  decorators: [withShell],
} satisfies Meta<typeof FormPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The current version, read-only: its fields as cards that do not open beside the form as a
 * requester sees it, each under the version, then every version newest first, the current one
 * marked and the facts said there alone; Edit for whoever may save one.
 */
export const Current: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Version 2", level: 2 })).toBeVisible();
    await expect(canvas.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Fields",
      "Preview",
      "Versions",
    ]);
    await expect(canvas.getAllByText("Published by")).toHaveLength(2);
    const fields = within(canvas.getByRole("list", { name: "Fields" }));
    await expect(fields.getAllByRole("listitem").map((f) => f.textContent)).toEqual([
      "Sentinel reason · Text · Required",
      "Sentinel amount · Currency · Saves to Sentinel amount",
      "Sentinel category · Choice",
    ]);
    await expect(fields.queryByRole("button")).toBeNull();
    const preview = within(canvas.getByRole("region", { name: "Preview" }));
    await expect(preview.getByRole("textbox", { name: "Sentinel reason" })).toBeVisible();
    const versions = within(canvas.getByRole("list", { name: "Versions" }));
    const [current] = versions.getAllByRole("listitem");
    // Each version says what it changed (AU-10).
    await expect(current).toHaveTextContent(/^Version 2Current.*Sentinel notes added, text\.$/);
    await expect(versions.getByRole("link", { name: "Version 1" })).toHaveAttribute(
      "href",
      "/projects/purchasing/forms/purchase-request/versions/1",
    );
    // Where it is used, each process a link (AU-10).
    await expect(canvas.getByRole("link", { name: "Purchase request" })).toHaveAttribute(
      "href",
      "/projects/purchasing/processes/purchase-request",
    );
    await expect(canvas.getByRole("link", { name: "Edit" })).toHaveAttribute(
      "href",
      "/projects/purchasing/forms/purchase-request/edit",
    );
  },
};

/** A form created and not yet saved says so, and that Edit adds its fields. */
export const NoVersion: Story = {
  parameters: { queries: formQueries({ versions: [] }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No version yet. Edit adds its fields.")).toBeVisible();
    await expect(canvas.queryByRole("list", { name: "Versions" })).toBeNull();
  },
};

/** With a draft kept on the server for the reader, Edit reads Continue editing (AU-11). */
export const ContinueEditing: Story = {
  beforeEach: () => {
    mockApi([]);
    keepDraft({ form_id: FORM_ID }, { schemaVersion: 1, fields: [] }, formVersion(2).id);
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole("link", { name: "Continue editing" })).toBeVisible();
  },
};

/** A reader who may not save its versions reads the form with no Edit. */
export const Reader: Story = {
  parameters: { queries: formQueries({ reader: session() }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("list", { name: "Versions" })).toBeVisible();
    await expect(canvas.queryByRole("link", { name: "Edit" })).toBeNull();
  },
};
