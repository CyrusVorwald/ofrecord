import { SidebarProvider } from "@ofrecord/ui/components/sidebar";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { formQueries, formVersion, purchaseForm, purchasing } from "@/testing/stories";
import { FormVersionPage } from "./form-page";

const first = formVersion(1, { schemaVersion: 1, fields: [purchaseForm.fields[0] as never] });

const meta = {
  title: "Forms/Version page",
  component: FormVersionPage,
  args: { project: purchasing(), slug: "purchase-request", number: 1 },
  parameters: { layout: "fullscreen", queries: formQueries({ versions: [first, formVersion(2)] }) },
  decorators: [
    (Story) => (
      <SidebarProvider>
        <div className="flex w-full flex-col">
          <Story />
        </div>
      </SidebarProvider>
    ),
  ],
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
