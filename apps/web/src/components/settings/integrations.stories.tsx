import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { chatIdentitiesOptions, chatWorkspacesOptions } from "@/lib/notifications";
import { contextAccounts, oauthClientList } from "@/lib/settings";
import { installationList, organizationSettingsOptions, webhookList } from "@/lib/tables";
import { administrator, mockApi, page, withShell } from "@/testing/stories";
import { IntegrationsPage } from "./integrations";

const hook = (failing: boolean) => ({
  status: "active",
  failing_since: failing ? "2026-10-20T10:00:00Z" : null,
});

const queries = (connected: boolean) => [
  [
    chatIdentitiesOptions.queryKey,
    {
      teams: true,
      tab: false,
      items: connected ? [{ platform: "teams", display_name: "Ada Approver" }] : [],
    },
  ],
  [
    chatWorkspacesOptions.queryKey,
    {
      slack: true,
      items: connected
        ? [{ name: "Kettle Basin", added_by: "Avery Admin", created_at: "2026-10-22T15:00:00Z" }]
        : [],
    },
  ],
  [
    organizationSettingsOptions.queryKey,
    { meetings: { teams_tenant_id: connected ? "kettlebasin.onmicrosoft.com" : null } },
  ],
  [
    contextAccounts().queryKey,
    {
      items: [
        {
          provider: "microsoft",
          apps: ["outlook"],
          available: true,
          account: connected ? "ada@kettlebasin.gov" : null,
        },
      ],
    },
  ],
  [
    oauthClientList.queryKey,
    { items: connected ? [{ revoked_at: null }, { revoked_at: null }] : [] },
  ],
  [webhookList.queryKey, page(connected ? [hook(true), hook(false)] : [])],
  [installationList.queryKey, page(connected ? [{ status: "active" }] : [])],
  [keys.session(), administrator()],
];

const meta = {
  title: "Settings/Integrations",
  component: IntegrationsPage,
  args: {},
  parameters: { layout: "fullscreen", queries: queries(true) },
  beforeEach: () => mockApi([]),
  decorators: [withShell],
} satisfies Meta<typeof IntegrationsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** One row per integration, each its state and one action to where it is managed. */
export const Connected: Story = {
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Integrations" }));
    await expect(list.getByText(/Connected to tenant kettlebasin\.onmicrosoft\.com/)).toBeVisible();
    await expect(list.getByText(/In Kettle Basin/)).toBeVisible();
    await expect(list.getByText(/2 webhooks on, 1 failing/)).toBeVisible();
    await expect(list.getByText(/2 allowed clients/)).toBeVisible();
    await expect(list.getByRole("link", { name: "Manage Slack" })).toHaveAttribute(
      "href",
      "/settings/organization#slack",
    );
    // Added, but the reader's own Slack is not connected: the second half, one press away.
    await expect(list.getByText(/Added by Avery Admin on 22 October 2026/)).toBeVisible();
    await expect(list.getByRole("link", { name: "Connect Slack" })).toHaveAttribute(
      "href",
      "/chat/slack/connect?from=integrations",
    );
  },
};

/** Back from Slack's consent: the line says it, at the top, once (wave 7, slice C). */
export const BackFromSlack: Story = {
  args: { slack: "added" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(
      "OfRecord is in your Slack workspace.",
    );
    await expect(canvas.getByRole("link", { name: "Connect Slack" })).toBeVisible();
  },
};

/** Back from Slack after the session ended, the directory says nothing changed. */
export const BackFromSlackExpired: Story = {
  args: { slack: "expired" },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status").textContent).toBe(
      "You were signed out before Slack sent you back. Nothing changed.",
    );
  },
};

/** Nothing connected: each row says so and offers to connect or add. */
export const NothingYet: Story = {
  parameters: { queries: queries(false) },
  play: async ({ canvas }) => {
    const list = within(canvas.getByRole("list", { name: "Integrations" }));
    // Add goes straight to Slack's own page to allow it, a full page there and back.
    await expect(list.getByRole("link", { name: "Add Slack" })).toHaveAttribute(
      "href",
      "/chat/slack/install?from=integrations",
    );
    await expect(list.getByRole("link", { name: "Connect Microsoft 365 tenant" })).toBeVisible();
    await expect(list.getByText(/Not in a Slack workspace/)).toBeVisible();
  },
};
