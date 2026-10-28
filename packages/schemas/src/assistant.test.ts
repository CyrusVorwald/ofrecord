import { describe, expect, it } from "vitest";
import { contracts } from "./contracts/index.ts";
import { assistantOf, type OperationDefinition, reachesOutsideAlways } from "./registry.ts";

/**
 * What the assistant and an outside client may do with each operation (ADR 0013, section 3;
 * docs/api-surface.md, The assistant and MCP clients), and the registry's MCP fields.
 */
const ops = contracts as readonly OperationDefinition[];
const named = (mode: string) =>
  ops
    .filter((op) => assistantOf(op) === mode)
    .map((op) => op.name)
    .sort();

describe("the assistant field", () => {
  it("holds every tier 3 operation to drafting and every tier 4 operation to the person", () => {
    for (const op of ops) {
      if (op.tier === 3) expect(assistantOf(op), op.name).toBe("draft");
      if (op.tier === 4) expect(assistantOf(op), op.name).toBe("person");
      if (op.tier === 1) expect(assistantOf(op), op.name).toBe("direct");
    }
  });

  it("drafts exactly the sensitive tier 2 operations the specification lists (2b)", () => {
    expect(
      ops
        .filter((op) => op.tier === 2 && op.sensitive !== undefined)
        .map((op) => op.name)
        .sort(),
    ).toEqual(
      [
        "add-chat-workspace",
        "allow-oauth-client",
        "attach-lead",
        "cancel-case-callback",
        "change-role",
        "archive-attribute",
        "archive-document",
        "archive-form",
        "archive-policy",
        "archive-process",
        "archive-project",
        "connect-chat-identity",
        "connect-microsoft-tenant",
        "create-comment",
        "create-page",
        "delegate",
        "delegate-across-projects",
        "delete-audit-view",
        "delete-comment",
        "disconnect-microsoft-tenant",
        "delete-view",
        "disable-external-participant",
        "disconnect-connection",
        "enable-template",
        "end-other-sessions",
        "export-audit-log",
        "export-cases",
        "export-members",
        "export-records",
        "export-organization",
        "freeze-page",
        "grant-role",
        "invite-external-participant",
        "remove-chat-workspace",
        "invite-member",
        "invite-members",
        "update-organization",
        "add-join-domain",
        "verify-join-domain",
        "remove-join-domain",
        "update-join-role",
        "recompute-deadlines",
        "remove-member",
        "remove-permission-rule",
        "restore-page-revision",
        "revoke-delegation",
        "revoke-oauth-client",
        "revoke-role",
        "save-form-version",
        "save-page-revision",
        "save-permission-rule",
        "save-policy-version",
        "save-process-version",
        "send-notice-again",
        "set-access-code",
        "set-permission-mode",
        "update-comment",
        "update-organization-settings",
        "update-project-audit-watch",
        "update-role",
        "install-app",
        "update-installation",
        "submit-app-version",
        "uninstall-app",
        "create-webhook",
        "update-webhook",
        "delete-webhook",
        "rotate-webhook-secret",
        "redeliver-webhook",
        "ping-webhook",
      ].sort(),
    );
    expect(named("person")).toEqual(["decide", "override-veto", "reconfirm", "waive-requirement"]);
  });

  it("names why each sensitive write waits, and holds every access change to a reason nothing loosens", () => {
    for (const op of ops) {
      if (op.sensitive) {
        expect(op.tier, op.name).toBe(2);
        expect(op.sensitive.length, op.name).toBeGreaterThan(0);
      }
    }
    const reasonsOf = (name: string) => ops.find((op) => op.name === name)?.sensitive ?? [];
    // Static review A2: ending access is changing access, which no rule loosens, not a removal.
    for (const name of [
      "remove-member",
      "revoke-role",
      "revoke-delegation",
      "disable-external-participant",
      "grant-role",
      "invite-member",
      "delegate",
      "revoke-oauth-client",
      "uninstall-app",
      "set-permission-mode",
      "save-permission-rule",
      "remove-permission-rule",
    ])
      expect(reasonsOf(name), name).toContain("access");
    // Each operation that reaches outside says so, so its MCP tool is open-world (parity P-0b).
    for (const name of [
      "send-notice-again",
      "invite-external-participant",
      "create-webhook",
      "update-webhook",
      "redeliver-webhook",
      "cancel-case-callback",
    ])
      expect(
        reachesOutsideAlways(ops.find((op) => op.name === name) as OperationDefinition),
        name,
      ).toBe(true);
  });

  it("marks destructive and idempotent writes only, and every removal the specification names", () => {
    for (const op of ops) {
      if (op.kind === "read") {
        expect(op.destructive, op.name).toBeUndefined();
        expect(op.idempotent, op.name).toBeUndefined();
      }
    }
    // docs/api-surface.md, Safety tiers: the operations that end or remove something.
    for (const name of [
      "close-case",
      "remove-requirement",
      "archive-document",
      "delete-comment",
      "delete-view",
      "archive-attribute",
      "archive-project",
      "remove-member",
      "revoke-role",
      "change-role",
      "revoke-oauth-client",
      "uninstall-app",
      "delete-webhook",
    ])
      expect(ops.find((op) => op.name === name)?.destructive, name).toBe(true);
  });

  it("keeps every alias apart from every name and every other alias", () => {
    const names = new Set(ops.map((op) => op.name));
    const aliases = ops.flatMap((op) => op.aliases ?? []);
    expect(new Set(aliases).size).toBe(aliases.length);
    for (const alias of aliases) expect(names.has(alias), alias).toBe(false);
  });
});
