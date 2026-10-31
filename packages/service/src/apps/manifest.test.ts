import { contracts, type OperationDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { impliedPermissions, OWN_VERSION, refusedForApps, resolveScopes } from "./manifest.ts";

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
  it("is read from the contracts: an operation untagged and asking no Organization permission is not refused for it", () => {
    // Once listed by hand; the tags decide now (quality H-5). Each of these does nothing for an App
    // or is refused by the Organization permission it asks.
    expect(refusedForApps(op("update-my-profile"))).toBeNull();
    expect(refusedForApps(op("disconnect-chat-identity"))).toBeNull();
    for (const name of ["export-members", "recompute-deadlines"])
      expect([name, refusedForApps(op(name))]).toEqual([
        name,
        "it needs a permission across the organization, which no app holds",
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

  it("tags access on every write that changes who may do what, so a new one is refused by default", () => {
    // The groups whose writes change grants, rules, identities, sign-in, or Installations; each
    // write there is tagged access or is named here with why it is not.
    const notAccess: Record<string, string> = {
      "update-my-preferences": "a person's own display settings",
      "mark-work-seen": "a person's own read marks",
      "update-my-profile": "a Member's own name; an App's call changes nothing",
      "disconnect-chat-identity": "the caller's own chat account, which an App has none of",
      "create-project": "makes a place; grants nothing",
      "update-project": "renames a place",
      "archive-project": "ends a place",
      "restore-project": "restores a place",
      "export-members": "reads members out; tagged outside",
      "recompute-deadlines": "recounts deadlines",
      "create-webhook": "an App's own webhook",
      "update-webhook": "an App's own webhook",
      "delete-webhook": "an App's own webhook",
      "rotate-webhook-secret": "an App's own webhook",
      "redeliver-webhook": "an App's own webhook",
      "ping-webhook": "an App's own webhook",
      "cancel-case-callback": "an App's own callback",
      "send-notice-again": "sends an assignment's notice again; tagged outside",
    };
    const accessGroups = ["organization", "permissions", "chat", "apps", "assignments"];
    const writes = every.filter(
      (c) =>
        c.kind !== "read" &&
        (accessGroups.includes(c.group) || /delegat|role|member|grant/.test(c.name)),
    );
    for (const c of writes)
      expect([c.name, c.sensitive?.includes("access") === true || c.name in notAccess]).toEqual([
        c.name,
        true,
      ]);
    for (const name of Object.keys(notAccess))
      expect(every.some((c) => c.name === name)).toBe(true);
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

  // Final review C5: a package of several cases needs project.export, so an App asking for the
  // package operations holds it with them, and asking for neither holds none.
  it("holds what an operation's bulk form needs with the operation", () => {
    expect(impliedPermissions(["generate-cases-audit-package"])).toContain("project.export");
    expect(impliedPermissions(["get-audit-package"])).toContain("project.export");
    expect(impliedPermissions(["generate-audit-package"])).not.toContain("project.export");
    expect(impliedPermissions(["list-cases"])).not.toContain("project.export");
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
