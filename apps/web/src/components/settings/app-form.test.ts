import { newestApiVersion } from "@ofrecord/schemas/api-versions";
import { describe, expect, it, vi } from "vitest";
import { manifestOf } from "./app-form";
import { lastUsed } from "./apps";

// A version after the one served today, so a manifest that pins a date of its own shows (D-5); the
// module's other exports kept, which the API client reads.
vi.mock("@ofrecord/schemas/api-versions", async (original) => ({
  ...(await original<typeof import("@ofrecord/schemas/api-versions")>()),
  newestApiVersion: "2099-01-01",
}));

describe("an app described by the form", () => {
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
  const slugFor = (name: string) => {
    const manifest = manifestOf({ ...base, name });
    return typeof manifest === "string" ? manifest : manifest.slug;
  };

  it("makes a slug of its name, as the manifest's slug rule asks", () => {
    expect(slugFor("Expense Sync 2")).toBe("expense-sync-2");
    expect(slugFor("  Zoë's app!  ")).toBe("zoe-s-app");
    expect(slugFor("x".repeat(60))).toHaveLength(40);
  });

  it("an app's slug starts with a letter and drops accents, by the shared rule (D-6)", () => {
    expect(slugFor("2nd Sync")).toBe("app-2nd-sync");
    expect(slugFor("Renée Sync")).toBe("renee-sync");
    expect(slugFor("!!!")).toBe("app");
    // No name, no slug: the form says the name is missing rather than suggesting one.
    expect(slugFor("")).toBe("");
  });

  it("a described app names whatever the newest API version is (D-5)", () => {
    const manifest = manifestOf(base);
    expect(typeof manifest !== "string" && manifest.api_version).toBe("2099-01-01");
  });

  it("writes the manifest, blank lines dropped, and refuses a key that is not JSON", () => {
    expect(manifestOf(base)).toEqual({
      slug: "expense-sync",
      name: "Expense sync",
      publisher: "Kettle IT",
      api_version: newestApiVersion,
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
