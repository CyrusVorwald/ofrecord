import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRouterState } from "@tanstack/react-router";
import { expect, screen, waitFor, within } from "storybook/test";
import { type Action, bind, useActions } from "@/lib/actions";
import { apple } from "@/lib/platform";
import type { Project } from "@/lib/tables";
import { PROJECT_ID, session, withShell } from "@/testing/stories";
import { GlobalKeys } from "./shortcut-help";

const purchasing: Project = {
  id: PROJECT_ID,
  name: "Purchasing",
  slug: "purchasing",
  archived_at: null,
  created_at: "2026-09-01T09:00:00.000Z",
  updated_at: "2026-09-01T09:00:00.000Z",
};

const on = (id: string, label: string, key: Action["key"], scope: Action["scope"]): Action => ({
  id,
  label,
  key,
  scope,
  kind: "focus",
  run: () => {},
});

/** A page's keys, as a list, a row, and an open requirement register them; and the address. */
function Page() {
  useActions([
    on("next", "Next row", bind("j"), "page"),
    on("down", "Next row", bind("ArrowDown", { fromNoControl: true }), "page"),
    on("take", "Take", bind("t"), "row"),
    on("close", "Close the step", bind("Escape"), "requirement"),
  ]);
  const href = useRouterState({ select: (state) => state.location.href });
  return (
    <main id="main" tabIndex={-1} className="flex flex-col gap-4 p-6">
      <button type="button">Somewhere on the page</button>
      <input aria-label="A field" className="border" />
      <output aria-label="Address">{href}</output>
    </main>
  );
}

const meta = {
  title: "Shell/Shortcut help",
  component: GlobalKeys,
  parameters: { layout: "fullscreen" },
  decorators: [withShell],
  args: { project: purchasing, projects: [purchasing], session: session() },
  render: (args) => (
    <>
      <GlobalKeys {...args} />
      <Page />
    </>
  ),
} satisfies Meta<typeof GlobalKeys>;
export default meta;
type Story = StoryObj<typeof meta>;

const help = () => screen.queryByRole("dialog", { name: "Keyboard shortcuts" });

/**
 * ? opens the help from anywhere but a field: every key the page and the app answer now, under
 * where each applies, an action once with all its keys. Escape closes it and focus goes back.
 */
export const ShortcutHelp: Story = {
  name: "Shortcut help",
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("textbox", { name: "A field" }));
    await userEvent.keyboard("?");
    await expect(help()).toBeNull();

    const button = canvas.getByRole("button", { name: "Somewhere on the page" });
    button.focus();
    await userEvent.keyboard("?");
    const dialog = within(
      (await screen.findByRole("dialog", { name: "Keyboard shortcuts" })) as HTMLElement,
    );
    const headings = dialog.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    await expect(headings).toEqual([
      "Anywhere",
      "On this page",
      "On the current row",
      "On the open step",
    ]);
    const line = (label: string) =>
      dialog
        .getAllByText(label, { exact: true })
        .map((text) => text.closest("li"))
        .find(Boolean) as HTMLElement;
    await expect(line("Keyboard shortcuts")).toHaveTextContent("?");
    await expect(line("Go to My work")).toHaveTextContent("Gthen W");
    await expect(line("Go to cases in Purchasing")).toHaveTextContent("Gthen C");
    await expect(line("Close a menu or a dialog")).toHaveTextContent("Esc");
    await expect(line("Next row")).toHaveTextContent("Jor↓");
    await expect(line("Take")).toHaveTextContent("T");
    await expect(line("Close the step")).toHaveTextContent("Esc");
    // Home is the Inbox here, so G then H is on the Inbox's line, not a line of its own.
    await expect(line("Go to Inbox")).toHaveTextContent(/Gthen I.*orGthen H/);
    await expect(dialog.queryByText("Go home", { exact: true })).toBeNull();
    await expect(line("Collapse sidebar")).toHaveTextContent("[");
    // Settings by its go-to key (SC-5).
    await expect(line("Go to Settings")).toHaveTextContent("Gthen S");

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(help()).toBeNull());
    await expect(button).toHaveFocus();
  },
};

/**
 * G then W goes to My work, G then S to Settings, and G then C to the Project's cases, from
 * anywhere but a field.
 */
export const GoToKeys: Story = {
  name: "Go to keys",
  play: async ({ canvas, userEvent }) => {
    const address = canvas.getByRole("status", { name: "Address" });
    canvas.getByRole("button", { name: "Somewhere on the page" }).focus();
    await userEvent.keyboard("gw");
    await waitFor(() => expect(address).toHaveTextContent("/work"));
    await userEvent.keyboard("gs");
    await waitFor(() => expect(address).toHaveTextContent("/settings"));
    await userEvent.keyboard("gc");
    await waitFor(() => expect(address).toHaveTextContent("/projects/purchasing/cases"));
    await userEvent.click(canvas.getByRole("textbox", { name: "A field" }));
    await userEvent.keyboard("gw");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(address).toHaveTextContent("/projects/purchasing/cases");
  },
};

/**
 * Ctrl or Cmd with "/" opens the help too, as Linear's does, with focus in its search field; what is
 * typed keeps the lines whose words or keys hold it, and says so when none do.
 */
export const SearchShortcuts: Story = {
  name: "Search shortcuts",
  play: async ({ canvas, userEvent }) => {
    canvas.getByRole("button", { name: "Somewhere on the page" }).focus();
    await userEvent.keyboard(apple ? "{Meta>}/{/Meta}" : "{Control>}/{/Control}");
    const dialog = within(
      (await screen.findByRole("dialog", { name: "Keyboard shortcuts" })) as HTMLElement,
    );
    const field = dialog.getByRole("searchbox", { name: "Search shortcuts" });
    await waitFor(() => expect(field).toHaveFocus());
    const labels = () =>
      dialog.queryAllByRole("listitem").map((item) => item.firstElementChild?.textContent);
    await expect(labels()).toContain("Take");
    await userEvent.type(field, "row");
    await waitFor(() => expect(labels()).toEqual(["Next row"]));
    await userEvent.clear(field);
    await userEvent.type(field, "zzz");
    await expect(await dialog.findByText("No shortcuts match.")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(help()).toBeNull());
  },
};

/**
 * With single-key shortcuts off (KB-7, WCAG 2.1.4), no key typed alone acts: J, G then W, and [ do
 * nothing; the help lists only the keys held with a modifier and says where to turn the rest on;
 * Ctrl or Cmd with "/" still opens it.
 */
export const SingleKeysOff: Story = {
  name: "Single-key shortcuts off",
  args: {
    session: (() => {
      const reader = session();
      return {
        ...reader,
        member: reader.member && { ...reader.member, single_key_shortcuts: false },
      };
    })(),
  },
  play: async ({ canvas, userEvent }) => {
    const address = canvas.getByRole("status", { name: "Address" });
    const before = address.textContent;
    canvas.getByRole("button", { name: "Somewhere on the page" }).focus();
    await userEvent.keyboard("gw?");
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(address).toHaveTextContent(before ?? "");
    await expect(help()).toBeNull();
    await userEvent.keyboard(apple ? "{Meta>}/{/Meta}" : "{Control>}/{/Control}");
    const dialog = within(
      (await screen.findByRole("dialog", { name: "Keyboard shortcuts" })) as HTMLElement,
    );
    await expect(dialog.getByText(/Single-key shortcuts are off/)).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Turn them on in Preferences" })).toBeVisible();
    const labels = dialog
      .queryAllByRole("listitem")
      .map((item) => item.firstElementChild?.textContent);
    await expect(labels).not.toContain("Go to My work");
    await expect(labels).not.toContain("Take");
    await expect(labels).toContain("Keyboard shortcuts");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(help()).toBeNull());
  },
};
