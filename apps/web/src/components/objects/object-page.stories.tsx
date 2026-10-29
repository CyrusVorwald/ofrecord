import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ProjectPage } from "@/components/shell/page-header";
import { keys } from "@/lib/keys";
import { attributeList, objectList, records } from "@/lib/tables";
import {
  attributeRow,
  definitionManager,
  OBJECT_ID,
  objectRow,
  PROJECT_ID,
  partyObject,
  purchasing,
  recordRow,
  wide,
  withShell,
} from "@/testing/stories";
import { ObjectPage } from "./object-page";
import { useObjectCrumbs } from "./object-route";

const queries = [
  [keys.session(), definitionManager()],
  [objectList(PROJECT_ID).queryKey, { items: [objectRow(), partyObject], next_cursor: null }],
  [
    attributeList({ object_id: OBJECT_ID }).queryKey,
    { items: [attributeRow(1, "amount", "currency")], next_cursor: null },
  ],
  [
    records.infiniteListOptions({
      object_id: OBJECT_ID,
      limit: 50,
      sort: "updated",
      direction: "desc",
    }).queryKey,
    { pages: [{ items: [recordRow(1)], next_cursor: null, total: 1 }], pageParams: [undefined] },
  ],
  [keys.viewPreferences(PROJECT_ID), { items: [] }],
  [
    attributeList({ object_id: partyObject.id }).queryKey,
    {
      items: [attributeRow(9, "name", "text", {}, { object_id: partyObject.id, is_builtin: true })],
      next_cursor: null,
    },
  ],
];

const meta = {
  title: "Objects/Object page",
  component: ObjectPage,
  args: { project: purchasing(), slug: "purchase-request", tab: "attributes" },
  parameters: {
    layout: "fullscreen",
    queries,
    url: "/projects/purchasing/objects/purchase-request/attributes",
  },
  decorators: [withShell],
} satisfies Meta<typeof ObjectPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The object's page: its plural name, its crumbs from the project as the project's data, its two
 * tabs, and its attributes with Add attribute for one who manages definitions.
 */
export const Attributes: Story = {
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { name: "Purchase requests", level: 1 }),
    ).toBeVisible();
    const tabs = within(canvas.getByRole("navigation", { name: "Purchase requests" }));
    await expect(tabs.getByRole("link", { name: "Records" })).toHaveAttribute(
      "href",
      "/projects/purchasing/objects/purchase-request",
    );
    await expect(tabs.getByRole("link", { name: "Attributes" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const crumbs = within(canvas.getByRole("navigation", { name: "breadcrumb" }));
    await expect(crumbs.getByRole("link", { name: "Purchasing" })).toHaveAttribute(
      "href",
      expect.stringContaining("/projects/purchasing/cases"),
    );
    await expect(crumbs.queryByText("Settings")).toBeNull();
    await expect(canvas.getByRole("button", { name: /^Sentinel amount/ })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Add attribute" })).toBeVisible();
  },
};

/** The Records tab: the object's records, each a link to its page, to one who may not add one. */
export const Records: Story = {
  args: { tab: "records" },
  globals: wide,
  play: async ({ canvas }) => {
    const table = within(canvas.getByRole("table", { name: "Purchase requests" }));
    await expect(table.getByRole("link", { name: "Sentinel vendor 1" })).toHaveAttribute(
      "href",
      `/projects/purchasing/objects/purchase-request/records/${recordRow(1).id}`,
    );
    await expect(canvas.queryByRole("button", { name: "New purchase request" })).toBeNull();
    // The list's frame is the case list's (SC-7): the name and count in the header, the heading
    // for a screen reader, Attributes at the header's end.
    const header = within(canvas.getByRole("banner"));
    await expect(header.getByText("1", { exact: true })).toBeVisible();
    await expect(header.getByRole("link", { name: "Attributes" })).toHaveAttribute(
      "href",
      "/projects/purchasing/objects/purchase-request/attributes",
    );
    await expect(canvas.getByRole("heading", { name: "Purchase requests", level: 1 })).toHaveClass(
      "sr-only",
    );
  },
};

/**
 * The organization's Party, to one who manages definitions in the project alone: its rows static,
 * read with their facts, and no Add attribute.
 */
export const OrganizationObject: Story = {
  args: { slug: "party" },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("Sentinel name")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /^Sentinel name/ })).toBeNull();
    await expect(canvas.queryByRole("button", { name: "Add attribute" })).toBeNull();
  },
};

/** An address no object has: not found, under the project's crumbs. */
export const Missing: Story = {
  render: function Missing(args) {
    return (
      <ProjectPage crumbs={useObjectCrumbs(args.project)} missing="This object does not exist" />
    );
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("This object does not exist")).toBeVisible();
  },
};
