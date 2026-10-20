import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, within } from "storybook/test";
import { keys } from "@/lib/keys";
import { mockApi, session, withShell } from "@/testing/stories";
import { ConnectedAccountsPage } from "./connected-accounts";

const microsoft = (account: string | null, granted: string[] = account ? ["outlook"] : []) => ({
  provider: "microsoft",
  apps: ["outlook", "teams", "sharepoint", "onedrive"],
  available: true,
  account,
  connected_at: account ? "2026-10-15T09:00:00.000Z" : null,
  granted_apps: granted,
});
const queries = (items: ReturnType<typeof microsoft>[]) => [
  [keys.session(), session()],
  [keys.contextAccounts(), { items }],
];

const meta = {
  title: "Settings/Connected accounts",
  component: ConnectedAccountsPage,
  parameters: { layout: "fullscreen", queries: queries([microsoft(null)]) },
  beforeEach: () => mockApi([]),
  decorators: [withShell],
} satisfies Meta<typeof ConnectedAccountsPage>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Not connected: what it serves, and Connect. */
export const NotConnected: Story = {
  play: async ({ canvas }) => {
    const list = within(await canvas.findByRole("list", { name: "Accounts" }));
    await expect(list.getByText("Microsoft 365 account")).toBeVisible();
    await expect(list.getByText(/Outlook, Microsoft Teams, SharePoint, OneDrive/)).toBeVisible();
    await expect(list.getByRole("button", { name: "Connect" })).toBeVisible();
  },
};

/** Connected: the account and when, Disconnect in the row's menu. */
export const Connected: Story = {
  args: { returned: "connected" },
  parameters: { queries: queries([microsoft("ada@example.com")]) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Your account is connected.")).toBeVisible();
    await expect(canvas.getByText(/ada@example.com · Outlook · Connected/)).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Connect" })).toBeNull();
  },
};

/** Connected for Outlook alone: each other app is added from the row's menu when first wanted. */
export const AddAnApp: Story = {
  parameters: { queries: queries([microsoft("ada@example.com")]) },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole("button", { name: "Actions for Microsoft 365 account" }),
    );
    const body = within(document.body);
    await expect(
      await body.findByRole("menuitem", { name: "Add Microsoft Teams" }),
    ).toBeInTheDocument();
    await expect(body.queryByRole("menuitem", { name: "Add Outlook" })).toBeNull();
  },
};

/** A deployment that offers none says so. */
export const NoneOffered: Story = {
  parameters: { queries: queries([]) },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText(/offers no account to connect/)).toBeVisible();
  },
};
