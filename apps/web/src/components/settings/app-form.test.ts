import { describe, expect, it } from "vitest";
import { manifestOf, slugOf } from "./app-form";
import { lastUsed } from "./apps";
import { eventGroups, eventName } from "./webhooks";

describe("an app described by the form", () => {
  it("makes a slug of its name, as the manifest's slug rule asks", () => {
    expect(slugOf("Expense Sync 2")).toBe("expense-sync-2");
    expect(slugOf("  Zoë's app!  ")).toBe("zoe-s-app");
    expect(slugOf("x".repeat(60))).toHaveLength(40);
  });

  it("writes the manifest, blank lines dropped, and refuses a key that is not JSON", () => {
    const base = {
      name: " Expense sync ",
      slug: "",
      description: "",
      publisher: "Kettle IT",
      scopes: [
        { key: 1, first: "list-cases", purpose: " Find what it filed. " },
        { key: 2, first: "", purpose: "" },
      ],
      hosts: [{ key: 1, first: "Hooks.Example.com", purpose: "Its receiver." }],
      publicKey: "",
    };
    expect(manifestOf(base)).toEqual({
      slug: "expense-sync",
      name: "Expense sync",
      publisher: "Kettle IT",
      api_version: "2026-10-11",
      scopes: [{ operation: "list-cases", purpose: "Find what it filed." }],
      hosts: [{ host: "hooks.example.com", purpose: "Its receiver." }],
    });
    expect(manifestOf({ ...base, publicKey: "{not json" })).toBe(
      "Give the public key as a JWK, in JSON.",
    );
  });
});

describe("an app's last use", () => {
  it("says when, in a list's words", () => {
    const now = new Date("2026-10-14T12:00:00Z");
    expect(lastUsed(null, now)).toBe("Not used yet");
    expect(lastUsed("2026-10-14T11:59:40Z", now)).toBe("Used just now");
    expect(lastUsed("2026-10-14T10:00:00Z", now)).toBe("Used 2h ago");
  });
});

describe("a webhook's events", () => {
  it("are grouped by what they are about and named in plain words", () => {
    const groups = new Map(eventGroups());
    expect(groups.get("Cases")).toContain("case.requirement_changed");
    expect(groups.get("People and access")).toEqual([
      "member.changed",
      "role_grant.changed",
      "delegation.changed",
    ]);
    expect([...groups.values()].flat()).toHaveLength(new Set([...groups.values()].flat()).size);
    expect(eventName("case.requirement_changed")).toBe("Requirement changed");
    expect(eventName("project.changed")).toBe("Project changed");
    expect(eventName("document_version.ready")).toBe("Document version ready");
  });
});
