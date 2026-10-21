import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { nativeMeta } from "@/testing/meetings";
import { mockApi, session, withShell } from "@/testing/stories";
import { CalendarConnectionsPage } from "./calendar-connections";

type Item = {
  provider: "microsoft" | "google";
  available: boolean;
  account: string | null;
  connected_at: string | null;
};
const queries = (allowed: boolean, items: Item[], native = true) => [
  [keys.session(), session()],
  [keys.calendarConnections(), { allowed, items }],
  ...(native ? [nativeMeta] : []),
];
const outlook = (account: string | null): Item => ({
  provider: "microsoft",
  available: true,
  account,
  connected_at: account ? "2026-10-15T09:00:00.000Z" : null,
});

const meta = {
  title: "Settings/Calendar",
  component: CalendarConnectionsPage,
  parameters: {
    layout: "fullscreen",
    queries: queries(true, [
      outlook(null),
      { provider: "google", available: true, account: null, connected_at: null },
    ]),
  },
  beforeEach: () => mockApi([]),
  decorators: [withShell],
} satisfies Meta<typeof CalendarConnectionsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Each calendar the deployment offers, read only, with Connect. */
export const NotConnected: Story = {
  play: async ({ canvas }) => {
    const list = within(await canvas.findByRole("list", { name: "Calendars" }));
    await expect(list.getByText("Outlook calendar")).toBeVisible();
    await expect(list.getAllByRole("button", { name: "Connect" })).toHaveLength(2);
  },
};

/** Connected: the account and when, Disconnect in the row's menu, as connected clients are. */
export const Connected: Story = {
  args: { returned: "connected" },
  parameters: { queries: queries(true, [outlook("ada@example.com")]) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Your calendar is connected.")).toBeVisible();
    await expect(canvas.getByText(/ada@example.com · Connected/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Connect" })).toBeNull();
  },
};

/** An organization that does not allow it says who can turn it on. */
export const NotAllowed: Story = {
  parameters: { queries: queries(false, [outlook(null)]) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/does not let people connect a calendar/)).toBeVisible();
  },
};

/**
 * While this deployment pauses meetings, the page by its address says calendars are not used here,
 * with the way back, never pointing at a hidden switch (SA-8).
 */
export const Paused: Story = {
  parameters: { queries: queries(false, [], false) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByRole("heading", { name: "Calendars are not used here" }),
    ).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Back to notifications" })).toBeVisible();
    await expect(canvas.queryByText(/Settings, Organization/)).toBeNull();
  },
};
