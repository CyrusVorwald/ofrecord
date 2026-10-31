import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { favouriteViews } from "@/lib/follows";
import type { Project } from "@/lib/tables";
import { session } from "@/testing/stories";
import { AppShell } from "./app-shell";

// A favourite's folder, named in a small dialog its row's menu opens (docs/client-architecture.md,
// Favorites and subscriptions).

const purchasing: Project = {
  id: "0190a000-0000-7000-8000-000000000101",
  name: "Purchasing",
  slug: "purchasing",
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
};

const meta = {
  title: "Shell/Favorite folders",
  component: AppShell,
  parameters: {
    layout: "fullscreen",
    queries: [
      [
        favouriteViews.queryKey,
        {
          items: [
            {
              view_id: "0190a000-0000-7000-8000-00000000e003",
              project_id: purchasing.id,
              project_slug: "purchasing",
              project_name: "Purchasing",
              name: "Sentinel big vendors",
              target: "cases",
              object_id: null,
              object_slug: null,
              position: 0,
              folder: "Sentinel vendors",
            },
          ],
        },
      ],
    ],
  },
  args: {
    session: session(),
    projects: [purchasing],
    project: purchasing,
    connection: "live",
    children: <div className="flex flex-1 p-6" />,
  },
} satisfies Meta<typeof AppShell>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * Rename folder, chosen from the folder's menu, names it in a dialog: Escape keeps the name typed
 * and puts focus back on the folder (review S2, S3), and Cancel discards the name.
 */
export const RenameFromTheMenu: Story = {
  name: "Rename from the menu",
  play: async ({ canvas, userEvent }) => {
    const favorites = within(await canvas.findByRole("list", { name: "Favorites" }));
    const folder = favorites.getByRole("button", { name: "Sentinel vendors" });
    const rename = async () => {
      await userEvent.pointer({ keys: "[MouseRight]", target: folder });
      await userEvent.click(await screen.findByRole("menuitem", { name: "Rename folder" }));
      const dialog = await screen.findByRole("dialog", { name: "Rename folder" });
      await waitFor(() => expect(dialog).toBeVisible());
      return within(dialog);
    };
    let dialog = await rename();
    await userEvent.type(dialog.getByLabelText("Name"), "Sentinel suppliers");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(folder).toHaveFocus());
    dialog = await rename();
    await expect(dialog.getByLabelText("Name")).toHaveValue("Sentinel suppliers");
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(folder).toHaveFocus());
    dialog = await rename();
    await expect(dialog.getByLabelText("Name")).toHaveValue("");
  },
};
