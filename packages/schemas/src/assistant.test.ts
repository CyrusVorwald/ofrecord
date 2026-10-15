import { describe, expect, it } from "vitest";
import { contracts } from "./contracts/index.ts";
import { assistantOf, type OperationDefinition } from "./registry.ts";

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
        .filter((op) => op.tier === 2 && op.assistant === "draft")
        .map((op) => op.name)
        .sort(),
    ).toEqual(
      [
        "add-chat-workspace",
        "allow-oauth-client",
        "archive-attribute",
        "archive-document",
        "archive-project",
        "connect-chat-identity",
        "create-comment",
        "delegate",
        "delete-comment",
        "delete-view",
        "disable-external-participant",
        "disconnect-connection",
        "enable-template",
        "grant-role",
        "invite-external-participant",
        "remove-chat-workspace",
        "invite-member",
        "recompute-deadlines",
        "remove-member",
        "remove-permission-rule",
        "revoke-delegation",
        "revoke-oauth-client",
        "revoke-role",
        "save-form-version",
        "save-permission-rule",
        "save-policy-version",
        "save-process-version",
        "send-notice-again",
        "set-permission-mode",
        "update-comment",
        "update-organization-settings",
        "update-project-audit-watch",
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
