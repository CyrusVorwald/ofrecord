import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { json } from "@/testing/fixtures";
import {
  formQueries,
  formVersion,
  mockApi,
  purchaseForm,
  purchasing,
  withShell,
} from "@/testing/stories";
import { FormVersionPage } from "./form-page";

const first = formVersion(1, { ...purchaseForm, fields: purchaseForm.fields.slice(0, 1) });

const meta = {
  title: "Forms/Version page",
  component: FormVersionPage,
  args: { project: purchasing(), slug: "purchase-request", number: 1 },
  parameters: { layout: "fullscreen", queries: formQueries({ versions: [first, formVersion(2)] }) },
  decorators: [withShell],
} satisfies Meta<typeof FormVersionPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** An earlier version, read-only, with its own fields and preview and the way to the current one. */
export const Earlier: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Version 1", level: 2 })).toBeVisible();
    await expect(
      within(canvas.getByRole("list", { name: "Fields" })).getAllByRole("listitem"),
    ).toHaveLength(1);
    const preview = within(canvas.getByRole("region", { name: "Preview" }));
    await expect(preview.queryByRole("textbox", { name: /Sentinel amount/ })).toBeNull();
    await expect(canvas.getByRole("link", { name: "Current version: 2" })).toHaveAttribute(
      "href",
      "/projects/purchasing/forms/purchase-request",
    );
  },
};

/** To one who may save the next version, an earlier version offers Edit from this version (AU-3). */
export const EditFromThisVersion: Story = {
  beforeEach: () => mockApi([]),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("button", { name: "Edit from this version" })).toBeVisible();
  },
};

/** A version restored from an earlier one says which, among its facts (AU-3). */
export const Restored: Story = {
  args: { number: 3 },
  parameters: {
    queries: formQueries({
      versions: [first, formVersion(2), { ...formVersion(3), restored_from_version_id: first.id }],
    }),
  },
  beforeEach: () => mockApi([]),
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Restored from")).toBeVisible();
    await expect(canvas.getByText("Version 1", { selector: "dd" })).toBeVisible();
    // The current version names none to edit from.
    await expect(canvas.queryByRole("button", { name: "Edit from this version" })).toBeNull();
  },
};

/**
 * What a version changed, its reason first among its facts (AU-10, AU-13), and Compare with,
 * which asks the server what going from the older to the newer changes.
 */
export const WhatChangedAndCompare: Story = {
  args: { number: 2 },
  parameters: {
    queries: formQueries({
      versions: [first, formVersion(2, purchaseForm, { reason: "Sentinel ask for more." })],
    }),
  },
  beforeEach: () =>
    mockApi([
      [
        /GET \/api\/v1\/forms\/[^/]+\/compare/,
        () => json(200, { changes: ["Sentinel compared change."] }),
      ],
    ]),
  play: async ({ canvas }) => {
    const changed = within(canvas.getByRole("region", { name: "What changed" }));
    await expect(changed.getByRole("listitem")).toHaveTextContent("Sentinel notes added, text.");
    await expect(canvas.getAllByRole("term")[0]).toHaveTextContent("Why");
    await expect(canvas.getByText("Sentinel ask for more.")).toBeVisible();
    const compare = within(canvas.getByRole("region", { name: "Compare" }));
    await expect(compare.getByText("From version 1 to version 2")).toBeVisible();
    await expect(await compare.findByText("Sentinel compared change.")).toBeVisible();
  },
};
