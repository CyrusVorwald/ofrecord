import { describe, expect, it } from "vitest";
import {
  type IntegrationReads,
  integrationRows,
  SLACK_CONNECT,
  SLACK_INSTALL,
} from "./integrations";

const failingHook = {
  status: "active",
  failing_since: "2026-10-20T10:00:00Z",
} as unknown as NonNullable<IntegrationReads["webhooks"]>["items"][number];
const okHook = { status: "active", failing_since: null } as typeof failingHook;

describe("the integrations directory (SA-5)", () => {
  it("says each state from its section's read, and checking while one is read", () => {
    const rows = integrationRows({
      identities: {
        teams: true,
        tab: false,
        items: [],
      } as unknown as IntegrationReads["identities"],
      workspaces: {
        slack: true,
        items: [
          { name: "Kettle Basin", added_by: "Avery Admin", created_at: "2026-10-22T15:00:00Z" },
        ],
      } as unknown as IntegrationReads["workspaces"],
      webhooks: { items: [failingHook, okHook] } as unknown as IntegrationReads["webhooks"],
    });
    const state = Object.fromEntries(rows.map((r) => [r.id, r.state]));
    expect(state).toMatchObject({
      teams: "Not connected for you",
      slack: "In Kettle Basin. Added by Avery Admin on 22 October 2026",
      webhooks: "2 webhooks on, 1 failing",
      microsoft: null,
      apps: null,
    });
    expect(rows.find((r) => r.id === "slack")).toMatchObject({
      action: "Manage",
      to: "/settings/organization",
      hash: "slack",
      follow: {
        text: "Connect your own account to approve from Slack.",
        action: "Connect Slack",
        href: SLACK_CONNECT,
      },
    });
    expect(rows.find((r) => r.id === "microsoft")).toMatchObject({ hash: "meetings" });
    expect(rows.find((r) => r.id === "teams")).toMatchObject({
      to: "/settings/notifications",
      hash: "teams",
    });
  });

  it("starts Slack's consent from the row, and asks nothing more once the reader's account is connected (slice C)", () => {
    const none = integrationRows({
      identities: { teams: false, items: [] } as unknown as IntegrationReads["identities"],
      workspaces: { slack: true, items: [] } as unknown as IntegrationReads["workspaces"],
    }).find((r) => r.id === "slack");
    expect(none).toMatchObject({ action: "Add", href: SLACK_INSTALL });
    expect(none?.follow).toBeUndefined();
    const connected = integrationRows({
      identities: {
        teams: false,
        items: [{ platform: "slack", display_name: "Avery Admin" }],
      } as unknown as IntegrationReads["identities"],
      workspaces: {
        slack: true,
        items: [{ name: "Kettle Basin", added_by: null, created_at: "2026-10-22T15:00:00Z" }],
      } as unknown as IntegrationReads["workspaces"],
    }).find((r) => r.id === "slack");
    expect(connected).toMatchObject({ state: "In Kettle Basin. Added on 22 October 2026" });
    expect(connected?.follow).toBeUndefined();
    expect(connected?.href).toBeUndefined();
  });

  it("leaves out what this deployment does not have", () => {
    const rows = integrationRows({
      identities: { teams: false, items: [] } as unknown as IntegrationReads["identities"],
      workspaces: { slack: false, items: [] } as unknown as IntegrationReads["workspaces"],
      accounts: { items: [] } as unknown as IntegrationReads["accounts"],
    });
    expect(rows.map((r) => r.id)).toEqual(["microsoft", "clients", "webhooks", "apps"]);
  });
});
