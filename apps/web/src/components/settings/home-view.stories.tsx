import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import { keys } from "@/lib/keys";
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
 * The reader's home view (wave 7, OWN-1): the organization's default until they choose, then the
 * Inbox, My work, a project's cases, or a saved view; Save sends it, and only a change enables it.
 */
export const HomeView: Story = {
  name: "Home view",
  play: async ({ canvas }) => {
    const select = await canvas.findByRole("combobox", { name: "Home view" });
    await expect(select).toHaveValue("");
    const save = canvas.getByRole("button", { name: "Save home view" });
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await userEvent.selectOptions(select, "work");
    await userEvent.click(save);
    await waitFor(() => expect(sent).toEqual([{ home_view: { kind: "work", id: null } }]));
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
    await userEvent.click(canvas.getByRole("button", { name: "Save home view" }));
    await expect(
      await canvas.findByText("That project is archived or not one you can open."),
    ).toBeVisible();
  },
};
