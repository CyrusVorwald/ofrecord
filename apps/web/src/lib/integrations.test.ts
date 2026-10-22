import { describe, expect, it } from "vitest";
import { type IntegrationReads, integrationRows } from "./integrations";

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
        items: [{ name: "Kettle Basin" }],
      } as unknown as IntegrationReads["workspaces"],
      webhooks: { items: [failingHook, okHook] } as unknown as IntegrationReads["webhooks"],
    });
    const state = Object.fromEntries(rows.map((r) => [r.id, r.state]));
    expect(state).toMatchObject({
      teams: "Not connected for you",
      slack: "In Kettle Basin",
      webhooks: "2 webhooks on, 1 failing",
      microsoft: null,
      apps: null,
    });
    expect(rows.find((r) => r.id === "slack")).toMatchObject({
      action: "Manage",
      to: "/settings/organization",
    });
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
