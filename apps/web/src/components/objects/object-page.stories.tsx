import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { ProjectPage } from "@/components/shell/page-header";
import { keys } from "@/lib/keys";
import { attributeList, objectList } from "@/lib/tables";
import {
  attributeRow,
  definitionManager,
  OBJECT_ID,
  objectRow,
  PROJECT_ID,
  partyObject,
  purchasing,
} from "@/testing/stories";
import { ObjectPage, useObjectCrumbs } from "./object-page";

const queries = [
  [keys.session(), definitionManager()],
  [objectList(PROJECT_ID).queryKey, { items: [objectRow(), partyObject], next_cursor: null }],
  [
    attributeList({ object_id: OBJECT_ID }).queryKey,
    { items: [attributeRow(1, "amount", "currency")], next_cursor: null },
  ],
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
  args: { project: purchasing(), slug: "purchase-request" },
  parameters: {
    layout: "fullscreen",
    queries,
    url: "/projects/purchasing/objects/purchase-request/attributes",
  },
  decorators: [
    (Story) => (
      <SidebarProvider>
        <div className="flex w-full flex-col">
          <Story />
        </div>
      </SidebarProvider>
    ),
  ],
} satisfies Meta<typeof ObjectPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The object's page: its name, its crumbs from the project as the project's data, and its
 * attributes with Add attribute for one who manages definitions.
 */
export const Attributes: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Purchase request", level: 1 })).toBeVisible();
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
