import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { sectionsFor } from "@/lib/settings-sections";
import { webhookList } from "@/lib/tables";
import { json } from "@/testing/fixtures";
import { administrator, mockApi, phone, session, withShell } from "@/testing/stories";
import { SettingsIndex, SettingsNav } from "./settings-nav";

const failing = {
  id: "0190a000-0000-7000-8000-00000000f001",
  last_delivery: { status: "failed" },
  failing_since: "2026-10-12T09:00:00.000Z",
};
const meta = {
  title: "Settings/Navigation",
  component: SettingsNav,
  args: { back: "/projects/purchasing/cases" },
  parameters: {
    layout: "fullscreen",
    url: "/settings/members",
    queries: [
      [keys.session(), administrator()],
      [webhookList.queryKey, { items: [failing], next_cursor: null }],
    ],
  },
  beforeEach: () => mockApi([[/GET \/api\/v1\/webhooks/, () => json(200, { items: [] })]]),
  decorators: [withShell],
} satisfies Meta<typeof SettingsNav>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * In the sidebar's place (SA-13), as Linear's settings: Back to app, to the page the reader left;
 * a search field; the organization's sections, then Your account; the section shown marked.
 */
export const Administrator: Story = {
  play: async ({ canvas }) => {
    const nav = within(canvas.getByRole("navigation", { name: "Settings" }));
    await expect(nav.getByRole("link", { name: "Back to app" })).toHaveAttribute(
      "href",
      "/projects/purchasing/cases",
    );
    const links = nav.getAllByRole("link").map((l) => l.textContent);
    await expect(links.slice(1, 3)).toEqual(["Members", "Roles"]);
    await expect(nav.getByText("Your account")).toBeVisible();
    await expect(links).toContain("Profile");
    await expect(nav.getByRole("link", { name: "Members" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  },
};

/** Typing narrows the sections by name and keyword; with none left it says so. */
export const Search: Story = {
  play: async ({ canvas }) => {
    const nav = within(canvas.getByRole("navigation", { name: "Settings" }));
    const field = nav.getByRole("searchbox", { name: "Search settings" });
    await userEvent.type(field, "time zone");
    await expect(
      nav
        .getAllByRole("link")
        .slice(1)
        .map((l) => l.textContent),
    ).toEqual(["Organization", "Profile", "Notifications"]);
    await userEvent.clear(field);
    await userEvent.type(field, "zzz");
    await expect(nav.getByRole("status")).toHaveTextContent("No settings match.");
  },
};

/** A member who administers nothing sees only their own sections. */
export const Member: Story = {
  parameters: { queries: [[keys.session(), session()]] },
  play: async ({ canvas }) => {
    const nav = within(canvas.getByRole("navigation", { name: "Settings" }));
    await expect(
      nav
        .getAllByRole("link")
        .slice(1)
        .map((l) => l.textContent),
    ).toEqual([
      "Profile",
      "Preferences",
      "Notifications",
      "Webhooks",
      "Connected accounts",
      "Connected clients",
    ]);
    await expect(nav.queryByText("Organization")).toBeNull();
  },
};

/**
 * At 390 px `/settings` is the list of every section the reader sees, each with its line, all
 * reachable without scrolling sideways (SET-X2), as Linear's mobile settings open on their index.
 */
export const PhoneIndex: Story = {
  globals: phone,
  render: () => <SettingsIndex />,
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
    const rows = ["Organization", "Your account"].flatMap((name) =>
      within(canvas.getByRole("list", { name })).getAllByRole("link"),
    );
    const listed = rows.map((l) => l.querySelector("span span")?.textContent);
    await expect(listed).toEqual(sectionsFor(administrator()));
    await expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
      document.documentElement.clientWidth,
    );
    for (const link of rows)
      await expect(link.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
  },
};
