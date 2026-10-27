import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import { setSingleKeys, useSingleKeys } from "@/lib/actions";
import { holdReaderTime, readerFormat } from "@/lib/format";
import { keys } from "@/lib/keys";
import { THEME_KEY } from "@/lib/theme";
import { viewList } from "@/lib/views";
import { failure, json } from "@/testing/fixtures";
import { mockApi, PROJECT_ID, projectsQuery, session, withShell } from "@/testing/stories";
import { PreferencesPage } from "./home-view";

let sent: Record<string, unknown>[] = [];

const meta = {
  title: "Settings/Preferences",
  component: PreferencesPage,
  parameters: {
    layout: "fullscreen",
    queries: [
      [keys.session(), session()],
      projectsQuery(),
      [viewList(PROJECT_ID).queryKey, { items: [], next_cursor: null }],
    ],
  },
  beforeEach: () => {
    sent = [];
    mockApi([
      [
        /PATCH \/api\/v1\/me\/preferences$/,
        (_request, body) => {
          sent.push(body);
          return json(200, {
            home_view: { kind: "work", id: null },
            home: { kind: "work", project_slug: null, view_id: null, from: "member" },
            single_key_shortcuts: body.single_key_shortcuts ?? true,
            time_format: body.time_format ?? "24h",
            theme: body.theme ?? "system",
          });
        },
      ],
      [/GET \/api\/v1\/whoami$/, () => json(200, session())],
    ]);
  },
  decorators: [withShell],
} satisfies Meta<typeof PreferencesPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * The reader's home view (wave 7, OWN-1): the organization's default, named, until they choose,
 * then the Inbox, My work, a project's cases, or a saved view; saved as it is chosen, with no Save
 * (daily walkthrough D-14).
 */
export const HomeView: Story = {
  name: "Home view",
  play: async ({ canvas }) => {
    const select = await canvas.findByRole("combobox", { name: "Home view" });
    await expect(select).toHaveValue("");
    await expect(
      canvas.getByRole("option", { name: "The organization's default (Inbox)" }),
    ).toBeInTheDocument();
    await expect(canvas.queryByRole("button", { name: /^Save/ })).toBeNull();
    await expect(canvas.getByText("Saved as you choose.")).toBeVisible();
    await userEvent.selectOptions(select, "work");
    await waitFor(() => expect(sent).toEqual([{ home_view: { kind: "work", id: null } }]));
  },
};

/**
 * The theme (owner, 24 October): the system's until chosen; Dark draws dark at once, keeps it in
 * this browser for the next page's first paint, and sends it.
 */
export const Theme: Story = {
  play: async ({ canvas }) => {
    const system = await canvas.findByRole("radio", { name: "System" });
    await expect(system).toBeChecked();
    const was = document.documentElement.classList.contains("dark");
    await userEvent.click(canvas.getByRole("radio", { name: "Dark" }));
    await expect(document.documentElement.classList.contains("dark")).toBe(true);
    await expect(localStorage.getItem(THEME_KEY)).toBe("dark");
    await waitFor(() => expect(sent).toEqual([{ theme: "dark" }]));
    // Back as it was, for the stories after.
    localStorage.removeItem(THEME_KEY);
    document.documentElement.classList.toggle("dark", was);
  },
};

/**
 * How times are written: 24-hour until chosen; 12-hour applies at once, before the server answers
 * (review N5), and is sent as it is chosen. The group is named by its short legend, its sentence
 * its description (review N4).
 */
export const TimeFormat: Story = {
  name: "Time format",
  play: async ({ canvas }) => {
    const group = await canvas.findByRole("group", { name: "Time format" });
    await expect(group).toHaveAccessibleDescription(/^How times are written\./);
    await expect(canvas.getByRole("radio", { name: "24-hour, 14:05" })).toBeChecked();
    await userEvent.click(canvas.getByRole("radio", { name: "12-hour, 2:05 pm" }));
    expect(readerFormat()).toBe("12h");
    await waitFor(() => expect(sent).toEqual([{ time_format: "12h" }]));
    await expect(canvas.getByRole("link", { name: "Profile" })).toBeVisible();
    holdReaderTime(null, "24h");
  },
};

/** A choice the server refuses says why under the field. */
export const Refused: Story = {
  beforeEach: () => {
    mockApi([
      [
        /PATCH \/api\/v1\/me\/preferences$/,
        () =>
          json(
            422,
            failure("refused", "That project is archived or not one you can open.", {
              refusal: {
                code: "home-view-unavailable",
                message: "That project is archived or not one you can open.",
              },
            }),
          ),
      ],
    ]);
  },
  play: async ({ canvas }) => {
    const select = await canvas.findByRole("combobox", { name: "Home view" });
    await userEvent.selectOptions(select, `project:${PROJECT_ID}`);
    await expect(
      await canvas.findByText("That project is archived or not one you can open."),
    ).toBeVisible();
  },
};

/** Shows whether the page's single keys act, as the registry holds it. */
function KeysState() {
  return <output aria-label="Single keys">{useSingleKeys() ? "on" : "off"}</output>;
}

/**
 * Single-key shortcuts (KB-7): on by default; unchecking turns them off at once, with no Save, and
 * sends the choice; the server's refusal puts them back.
 */
export const SingleKeys: Story = {
  name: "Single-key shortcuts",
  render: () => (
    <>
      <PreferencesPage />
      <KeysState />
    </>
  ),
  play: async ({ canvas }) => {
    const box = await canvas.findByRole("checkbox", { name: /Single-key shortcuts/ });
    await expect(box).toBeChecked();
    await userEvent.click(box);
    await expect(box).not.toBeChecked();
    await expect(canvas.getByRole("status", { name: "Single keys" })).toHaveTextContent("off");
    await waitFor(() => expect(sent).toEqual([{ single_key_shortcuts: false }]));
    setSingleKeys(true);
  },
};
