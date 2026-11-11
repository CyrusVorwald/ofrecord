import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { failure, json } from "@/testing/fixtures";
import { mockApi, offline, session, withSettingsOffline } from "@/testing/stories";
import { ChatAccountsSection } from "./chat-accounts";

type Identities = Output<"list-chat-identities">;
const connected: Identities["items"][number] = {
  id: "0199d0a1-0000-7000-8000-0000000000c1",
  platform: "teams",
  tenant_id: "72f988bf-86f1-41af-91ab-2d7cd011db47",
  display_name: "Ada Approver",
  basis: "connected",
  created_at: "2026-10-11T15:00:00.000Z",
};
const entra: Identities["items"][number] = {
  ...connected,
  id: "0199d0a1-0000-7000-8000-0000000000c2",
  basis: "entra_same_tenant",
};
const queries = (identities: Identities) => [
  [keys.chatIdentities(), identities],
  [keys.session(), session()],
];
let disconnected: string[] = [];

const meta = {
  title: "Settings/Chat accounts",
  component: ChatAccountsSection,
  args: { platform: "teams" },
  parameters: {
    queries: queries({ teams: true, teams_tab: false, slack: false, items: [connected] }),
  },
  beforeEach: () => {
    disconnected = [];
    mockApi([
      [
        /DELETE \/api\/v1\/chat-identities\/[^/]+$/,
        (request) => {
          const id = new URL(request.url).pathname.split("/").at(-1) ?? "";
          disconnected.push(id);
          return json(200, { id, disconnected: true });
        },
      ],
      [
        /GET \/api\/v1\/chat-identities$/,
        () =>
          json(200, {
            teams: true,
            teams_tab: false,
            slack: false,
            items: disconnected.length ? [] : [connected],
          }),
      ],
    ]);
  },
} satisfies Meta<typeof ChatAccountsSection>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A connected account by the name Teams gave it and when it was connected, with Disconnect, which
 * takes it off the list once the server answers.
 */
export const Connected: Story = {
  play: async ({ canvas, userEvent }) => {
    await expect(canvas.getByRole("heading", { name: "Microsoft Teams" })).toBeVisible();
    await expect(canvas.getByText("Ada Approver")).toBeVisible();
    await expect(canvas.getByText("Connected on 11 October 2026.")).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(disconnected).toEqual([connected.id]));
    // The list is read again once the server answers, which a loaded machine takes longer to do.
    await expect(
      await canvas.findByText(
        "No Teams account is connected. In Teams, add the OfRecord app and choose Connect.",
        {},
        { timeout: 10_000 },
      ),
    ).toBeVisible();
  },
};

/** No account yet: how to connect one, from Teams. */
export const NoneConnected: Story = {
  parameters: { queries: queries({ teams: true, teams_tab: false, slack: false, items: [] }) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(
        "No Teams account is connected. In Teams, add the OfRecord app and choose Connect.",
      ),
    ).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};

/** An account the organization's Microsoft sign-in made the reader's, which a disconnect would not end. */
export const ThroughMicrosoftSignIn: Story = {
  parameters: { queries: queries({ teams: true, teams_tab: false, slack: false, items: [entra] }) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText("Yours through your organization's Microsoft sign-in."),
    ).toBeVisible();
    await expect(canvas.queryByRole("button", { name: "Disconnect" })).toBeNull();
  },
};

/** A deployment that does not use Teams shows nothing. */
export const NoTeams: Story = {
  parameters: { queries: queries({ teams: false, teams_tab: false, slack: false, items: [] }) },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("section")).toBeNull();
  },
};

const refusal = "Sentinel refused disconnect.";

/** A refusal shows under the list, and the account stays. */
export const Refused: Story = {
  beforeEach: () =>
    mockApi([
      [/DELETE \/api\/v1\/chat-identities\/[^/]+$/, () => json(404, failure("not_found", refusal))],
      [
        /GET \/api\/v1\/chat-identities$/,
        () => json(200, { teams: true, teams_tab: false, slack: false, items: [connected] }),
      ],
    ]),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole("button", { name: "Disconnect" }));
    await expect(await canvas.findByText(refusal)).toBeVisible();
    await expect(canvas.getByText("Ada Approver")).toBeVisible();
  },
};

/** Offline, Disconnect says why it does nothing, by the line the settings' layout shows. */
export const Offline: Story = {
  beforeEach: offline,
  decorators: [withSettingsOffline],
  play: async ({ canvas }) => {
    const button = canvas.getByRole("button", { name: "Disconnect" });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(button).toHaveAccessibleDescription("You are offline. Changes need a connection.");
  },
};

const slackAccount: Identities["items"][number] = {
  ...connected,
  id: "0199d0a1-0000-7000-8000-0000000000c3",
  platform: "slack",
  tenant_id: "T0FAKE0001",
  display_name: "Ada Approver",
};

/** Slack, once the organization added a workspace: the account connected, with Disconnect. */
export const SlackConnected: Story = {
  args: { platform: "slack" },
  parameters: {
    queries: queries({ teams: false, teams_tab: false, slack: true, items: [slackAccount] }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("heading", { name: "Slack" })).toBeVisible();
    await expect(canvas.getByRole("list", { name: "Slack accounts" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Disconnect" })).toBeVisible();
    await expect(canvas.queryByRole("link", { name: "Connect Slack" })).toBeNull();
  },
};

/** Slack with no account yet: Connect Slack, a link to Slack's own sign-in page and back. */
export const SlackNoneConnected: Story = {
  args: { platform: "slack" },
  parameters: { queries: queries({ teams: false, teams_tab: false, slack: true, items: [] }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByText("No Slack account is connected.")).toBeVisible();
    await expect(canvas.getByRole("link", { name: "Connect Slack" })).toHaveAttribute(
      "href",
      "/chat/slack/connect",
    );
  },
};

/** Back from Slack after the session ended, the section says nothing changed, as Cancel does. */
export const SlackReturnedExpired: Story = {
  args: { platform: "slack", returned: "expired" },
  parameters: { queries: queries({ teams: false, teams_tab: false, slack: true, items: [] }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status").textContent).toBe(
      "You were signed out before Slack sent you back. Nothing changed.",
    );
  },
};

/** An organization that added no Slack workspace shows no Slack section. */
export const NoSlackWorkspace: Story = {
  args: { platform: "slack" },
  parameters: { queries: queries({ teams: true, teams_tab: false, slack: false, items: [] }) },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("section")).toBeNull();
  },
};

/** A boundary Teams cannot reach: OfRecord opens as a tab in Teams, and the section says why. */
export const TeamsTab: Story = {
  parameters: { queries: queries({ teams: false, teams_tab: true, slack: false, items: [entra] }) },
  play: async ({ canvas }) => {
    await expect(
      canvas.getByText(
        /Teams cannot reach this deployment, so approvals open in OfRecord inside Teams\./,
      ),
    ).toBeVisible();
    await expect(canvas.queryByRole("button")).toBeNull();
  },
};
