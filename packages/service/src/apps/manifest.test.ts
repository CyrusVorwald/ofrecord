import { contracts, type OperationDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  impliedPermissions,
  neverForApps,
  OWN_VERSION,
  refusedForApps,
  resolveScopes,
} from "./manifest.ts";

/**
 * What an App may hold and what its App Actor is granted (ADR 0014, section 1), each entry pinned,
 * so removing one or widening a filter fails a test (wave 5 dynamic review: `impliedPermissions`
 * and the list of what no App holds).
 */
const op = (name: string) => {
  const found = (contracts as readonly OperationDefinition[]).find((c) => c.name === name);
  if (!found) throw new Error(name);
  return found;
};

describe("what no App holds", () => {
  const never = [
    "invite-member",
    "invite-members",
    "remove-member",
    "grant-role",
    "revoke-role",
    "delegate",
    "delegate-across-projects",
    "update-organization",
    "export-members",
    "update-my-profile",
    "end-other-sessions",
    "add-join-domain",
    "verify-join-domain",
    "remove-join-domain",
    "update-join-role",
    "revoke-delegation",
    "connect-chat-identity",
    "disconnect-chat-identity",
    "allow-oauth-client",
    "change-role",
    "revoke-oauth-client",
    "update-organization-settings",
    "update-project-audit-watch",
    "recompute-deadlines",
    "disable-external-participant",
    "install-app",
    "update-installation",
    "uninstall-app",
    "add-chat-workspace",
    "remove-chat-workspace",
    "disconnect-connection",
    "save-permission-rule",
    "remove-permission-rule",
    "set-permission-mode",
  ];

  it("is exactly the access, settings, and Installation operations, each refused by name", () => {
    expect([...neverForApps].sort()).toEqual([...never].sort());
    for (const name of never)
      expect([name, refusedForApps(op(name))]).toEqual([
        name,
        "no app changes access, settings, or installations",
      ]);
  });

  it("refuses a person's own Drafts and what only a person takes, and lets the engine hold a decision", () => {
    for (const name of ["send-draft", "update-draft", "audit-draft"])
      expect([name, refusedForApps(op(name))]).toEqual([name, "only a person can, in OfRecord"]);
    for (const name of ["discard-draft", "close-case"])
      expect([name, refusedForApps(op(name))]).toEqual([name, "only a person can"]);
    for (const name of ["decide", "reconfirm", "start-case", "add-evidence", "create-webhook"])
      expect([name, refusedForApps(op(name))]).toEqual([name, null]);
  });
});

describe("the floor every App call meets, read from the contracts", () => {
  const every = contracts as readonly OperationDefinition[];

  it("refuses every operation tagged access, but an App's own next version", () => {
    for (const c of every.filter((c) => c.sensitive?.includes("access")))
      expect([c.name, refusedForApps(c)]).toEqual([
        c.name,
        c.name === OWN_VERSION ? null : "no app changes access, settings, or installations",
      ]);
  });

  it("refuses every operation only a person's own pages call (registry: an outside client is refused it)", () => {
    const own = every.filter((c) => c.ownPagesOnly);
    expect(own.length).toBeGreaterThan(0);
    for (const c of own) expect([c.name, refusedForApps(c)]).not.toEqual([c.name, null]);
    for (const name of [
      "get-personal-notes",
      "get-case-brief",
      "list-conversations",
      "record-case-open",
    ])
      expect([name, refusedForApps(op(name))]).toEqual([name, "only a person can, in OfRecord"]);
  });

  it("never lets a group pick up an access or own-pages operation", () => {
    const groupOf = (group: string) =>
      resolveScopes({
        slug: "x",
        name: "X",
        api_version: "2026-10-21",
        scopes: [{ group, purpose: "x" }],
        hosts: [],
      } as never)[0]?.operations ?? [];
    expect(groupOf("assignments")).not.toContain("set-access-code");
    expect(groupOf("assignments")).not.toContain("delegate");
    expect(groupOf("meetings")).not.toContain("get-personal-notes");
  });
});

describe("what needs a permission across the organization", () => {
  it("is refused when asked for, since an App Actor holds permissions in its Projects only (B12)", () => {
    for (const name of [
      "list-audit-events",
      "create-project",
      "list-templates",
      "create-document-type",
    ])
      expect([name, refusedForApps(op(name))]).toEqual([
        name,
        "it needs a permission across the organization, which no app holds",
      ]);
  });
});

describe("what an App Actor is granted", () => {
  const base = ["project.cases.read_all", "project.read"];

  it("reads every Case of its Projects only when a Scope reads Cases (B4), and nothing more", () => {
    expect(impliedPermissions([])).toEqual(["project.read"]);
    expect(impliedPermissions(["list-cases", "get-case"])).toEqual(
      [
        ...new Set([...base, ...op("list-cases").permissions, ...op("get-case").permissions]),
      ].sort(),
    );
  });

  it("completes Assignments to decide or reconfirm, and writes to start, add evidence, or set a fact", () => {
    expect(impliedPermissions(["decide"])).toContain("project.assignments.complete");
    expect(impliedPermissions(["reconfirm"])).toContain("project.assignments.complete");
    for (const name of ["start-case", "add-evidence", "set-fact"])
      expect([name, impliedPermissions([name]).includes("project.write")]).toEqual([name, true]);
    expect(impliedPermissions(["list-cases"])).not.toContain("project.assignments.complete");
    expect(impliedPermissions(["list-cases"])).not.toContain("project.write");
  });

  it("never carries an Organization permission an operation declares", () => {
    const organizational = (contracts as readonly OperationDefinition[]).filter((c) =>
      c.permissions.some((p) => !p.startsWith("project.")),
    );
    expect(organizational.length).toBeGreaterThan(0);
    const granted = impliedPermissions(organizational.map((c) => c.name));
    expect(granted.every((p) => p.startsWith("project."))).toBe(true);
  });
});
