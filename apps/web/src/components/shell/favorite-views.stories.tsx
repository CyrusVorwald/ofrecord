import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, screen, waitFor, within } from "storybook/test";
import { favoriteViews } from "@/lib/follows";
import type { Project } from "@/lib/tables";
import { failure, json } from "@/testing/fixtures";
import { mockApi, session } from "@/testing/stories";
import { AppShell } from "./app-shell";

// A favorite's folder, named in a small dialog its row's menu opens (docs/client-architecture.md,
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
        favoriteViews.queryKey,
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
 * and puts focus back on the folder (review S2, S3), and Cancel puts the folder's name back.
 */
export const RenameFromTheMenu: Story = {
  name: "Rename from the menu",
  play: async ({ canvas, userEvent }) => {
    const favorites = within(await canvas.findByRole("list", { name: "Favorites" }));
    const folder = favorites.getByRole("button", { name: "Sentinel vendors" });
    const rename = () => renaming(canvas, userEvent);
    let dialog = await rename();
    await userEvent.keyboard("Sentinel suppliers");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(folder).toHaveFocus());
    dialog = await rename();
    await expect(dialog.getByLabelText("Name")).toHaveValue("Sentinel suppliers");
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(folder).toHaveFocus());
    dialog = await rename();
    await expect(dialog.getByLabelText("Name")).toHaveValue("Sentinel vendors");
  },
};

/**
 * Rename folder opens on the folder's name, all of it selected, so typing replaces it and an arrow
 * key keeps it, as Save as new view does (quality sweep f-38).
 */
export const RenameStartsFromTheName: Story = {
  play: async ({ canvas, userEvent }) => {
    const dialog = await renaming(canvas, userEvent);
    const name = dialog.getByLabelText("Name") as HTMLInputElement;
    await expect(name).toHaveValue("Sentinel vendors");
    await waitFor(() => expect(name).toHaveFocus());
    await expect([name.selectionStart, name.selectionEnd]).toEqual([0, "Sentinel vendors".length]);
    await userEvent.keyboard("Sentinel suppliers");
    await expect(name).toHaveValue("Sentinel suppliers");
  },
};

/** Opens Rename folder from the folder's menu, once shown. */
async function renaming(
  canvas: Parameters<NonNullable<Story["play"]>>[0]["canvas"],
  userEvent: Parameters<NonNullable<Story["play"]>>[0]["userEvent"],
) {
  const favorites = within(await canvas.findByRole("list", { name: "Favorites" }));
  const folder = favorites.getByRole("button", { name: "Sentinel vendors" });
  await userEvent.pointer({ keys: "[MouseRight]", target: folder });
  await userEvent.click(await screen.findByRole("menuitem", { name: "Rename folder" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename folder" });
  await waitFor(() => expect(dialog).toBeVisible());
  return within(dialog);
}

let renames: unknown[] = [];

/**
 * A name past 60 characters says the contract's words at the Name field, and nothing is sent to
 * rename (f-39).
 */
export const FolderNameTooLongShowsTheContractsWords: Story = {
  beforeEach: () => {
    renames = [];
    mockApi([
      [
        /POST \/api\/v1\/view-favorite-folders\/rename$/,
        (_request, body) => {
          renames.push(body);
          return json(200, { folder: "x", moved: 1 });
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const dialog = await renaming(canvas, userEvent);
    const name = dialog.getByLabelText("Name");
    await waitFor(() => expect(name).toHaveFocus());
    await userEvent.keyboard("x".repeat(61));
    await userEvent.click(dialog.getByRole("button", { name: "Rename" }));
    await waitFor(() =>
      expect(name).toHaveAccessibleDescription("A folder name is at most 60 characters."),
    );
    await expect(renames).toEqual([]);
  },
};

let answer: (() => void) | undefined;

/**
 * A rename the server refuses keeps the dialog open: its act says Sending while the write is out,
 * and the refusal shows in it (f-39).
 */
export const ARefusedRenameKeepsTheDialogOpen: Story = {
  beforeEach: () => {
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    mockApi([
      [
        /POST \/api\/v1\/view-favorite-folders\/rename$/,
        async () => {
          await held;
          return json(409, failure("conflict", "Sentinel a folder could not be renamed just now."));
        },
      ],
    ]);
  },
  play: async ({ canvas, userEvent }) => {
    const dialog = await renaming(canvas, userEvent);
    await waitFor(() => expect(dialog.getByLabelText("Name")).toHaveFocus());
    await userEvent.keyboard("Sentinel suppliers");
    await userEvent.click(dialog.getByRole("button", { name: "Rename" }));
    await expect(await dialog.findByRole("button", { name: "Sending" })).toBeVisible();
    answer?.();
    await expect(
      await dialog.findByText("Sentinel a folder could not be renamed just now."),
    ).toBeVisible();
    await expect(screen.getByRole("dialog", { name: "Rename folder" })).toBeVisible();
  },
};
