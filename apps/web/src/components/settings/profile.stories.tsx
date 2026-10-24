import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor, within } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { zoneLabel } from "@/lib/time-zones";
import { json } from "@/testing/fixtures";
import { mockApi, offline, session, withShell, withToaster } from "@/testing/stories";
import { ProfilePage } from "./profile";

type Preferences = Output<"get-notification-preferences">;
const defaults: Preferences = {
  mentioned: "daily",
  replied: "daily",
  decided: "off",
  commented: "off",
  checks_ceiling_raised: "daily",
  view_matched: "off",
  always_at_once: ["assigned"],
  time_zone: "Europe/London",
  summary_hour: 8,
};
const queries = (preferences: Preferences) => [
  [keys.notificationPreferences(), preferences],
  [keys.session(), session()],
];
let sent: { path: string; body: Record<string, unknown> }[] = [];

const meta = {
  title: "Settings/Profile",
  component: ProfilePage,
  parameters: { layout: "fullscreen", queries: queries(defaults) },
  beforeEach: () => {
    sent = [];
    mockApi([
      [
        /PATCH \/api\/v1\/me$/,
        (_request, body) => {
          sent.push({ path: "me", body });
          return json(200, body);
        },
      ],
      [
        /POST \/api\/v1\/me\/sessions\/end-others$/,
        (_request, body) => {
          sent.push({ path: "end-others", body });
          return json(200, { ended: 2 });
        },
      ],
      [
        /PATCH \/api\/v1\/notification-preferences$/,
        (_request, body) => {
          sent.push({ path: "preferences", body });
          return json(200, { ...defaults, ...body });
        },
      ],
      [/GET \/api\/v1\/notification-preferences$/, () => json(200, defaults)],
      [/GET \/api\/v1\/whoami$/, () => json(200, session())],
    ]);
  },
  decorators: [withShell, withToaster],
} satisfies Meta<typeof ProfilePage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The page names itself; the name, the address, the zone, and the other sessions, each a row. */
export const Defaults: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { level: 1, name: "Profile" })).toBeVisible();
    await expect(canvas.getByText(session().actor.display_name)).toBeVisible();
    await expect(canvas.getByText(/You sign in and are emailed at this address/)).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Time zone" })).toHaveValue(
      zoneLabel("Europe/London"),
    );
    await expect(canvas.getByRole("button", { name: "Sign out of other sessions" })).toBeVisible();
  },
};

/** Change your name: the field in place, saved, and the field closes. */
export const Rename: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Change your name" }));
    const form = within(canvas.getByRole("form", { name: "Change your name" }));
    const field = form.getByRole("textbox", { name: "Name" });
    await userEvent.clear(field);
    await userEvent.type(field, "Riley Quinn");
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(sent).toEqual([{ path: "me", body: { display_name: "Riley Quinn" } }]),
    );
    await waitFor(() =>
      expect(canvas.queryByRole("form", { name: "Change your name" })).toBeNull(),
    );
  },
};

/**
 * A time zone is found by typing any word of it and chosen, and sent; the browser's and the common
 * zones are suggested first.
 */
export const ChangeTimeZone: Story = {
  play: async ({ canvas, userEvent }) => {
    const field = canvas.getByRole("combobox", { name: "Time zone" });
    await userEvent.click(field);
    const list = within(document.body);
    await expect(await list.findByText("Suggested")).toBeVisible();
    await userEvent.clear(field);
    await userEvent.type(field, "tokyo");
    await userEvent.click(await list.findByRole("option", { name: /Asia\/Tokyo/ }));
    await waitFor(() =>
      expect(sent).toEqual([{ path: "preferences", body: { time_zone: "Asia/Tokyo" } }]),
    );
  },
};

/** Before the browser has reported a zone, times follow UTC, and the page says so. */
export const TimeZoneUnknown: Story = {
  parameters: { queries: queries({ ...defaults, time_zone: null }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/has not reported your time zone yet/)).toBeVisible();
    await expect(canvas.getByRole("combobox", { name: "Time zone" })).toHaveValue(zoneLabel("UTC"));
  },
};

/**
 * Sign out of other sessions asks first in place, with the server's sentence, then sends once and
 * says how many it ended; nothing is undone from the toast.
 */
export const SignOutElsewhere: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Sign out of other sessions" }));
    const confirm = within(canvas.getByRole("group", { name: "Sign out of other sessions" }));
    await expect(
      confirm.getByText(/Anyone signed in as you elsewhere must sign in again/),
    ).toBeVisible();
    await expect(sent).toEqual([]);
    await userEvent.click(confirm.getByRole("button", { name: "Sign out of other sessions" }));
    await waitFor(() => expect(sent).toEqual([{ path: "end-others", body: {} }]));
    const toast = await within(document.body).findByText("Signed out of 2 other sessions");
    await expect(toast).toBeVisible();
    await expect(within(document.body).queryByRole("button", { name: "Undo" })).toBeNull();
  },
};

/** Offline, the zone and the other sessions cannot be changed, and the page says once why. */
export const Offline: Story = {
  beforeEach: offline,
  play: async ({ canvas }) => {
    await expect(canvas.getAllByText("You are offline. Changes need a connection.")).toHaveLength(
      1,
    );
    await expect(canvas.getByRole("combobox", { name: "Time zone" })).toBeDisabled();
  },
};
