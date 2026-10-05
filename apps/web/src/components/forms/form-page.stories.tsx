import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { formDraftKey, formQueries, formVersion, purchasing, session } from "@/testing/stories";
import { FormPage } from "./form-page";

const meta = {
  title: "Forms/Form page",
  component: FormPage,
  args: { project: purchasing(), slug: "purchase-request" },
  parameters: { layout: "fullscreen", queries: formQueries() },
  // A draft an editor story kept is none of these stories'.
  beforeEach: () => localStorage.removeItem(formDraftKey()),
  decorators: [
    (Story) => (
      <SidebarProvider>
        <div className="flex w-full flex-col">
          <Story />
        </div>
      </SidebarProvider>
    ),
  ],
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
    await expect(canvas.getAllByText("Saved by")).toHaveLength(2);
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
    const [current, first] = versions.getAllByRole("listitem");
    await expect(current).toHaveTextContent(/^Version 2Current/);
    await expect(
      within(first as HTMLElement).getByRole("link", { name: "Version 1" }),
    ).toHaveAttribute("href", "/projects/purchasing/forms/purchase-request/versions/1");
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

/** With a draft kept in this browser, Edit reads Continue editing. */
export const ContinueEditing: Story = {
  beforeEach: () => {
    localStorage.setItem(
      formDraftKey(),
      JSON.stringify({ base_version_id: formVersion(2).id, value: { fields: [] } }),
    );
    return () => localStorage.removeItem(formDraftKey());
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("link", { name: "Continue editing" })).toBeVisible();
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
