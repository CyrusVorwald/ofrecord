import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";

/** Generated documents count as user-facing: the OpenAPI output must not contain banned engine words. */
const glossary = readFileSync(new URL("../../../docs/glossary.md", import.meta.url), "utf8");
const table = glossary.split("## Words that never appear on a user-facing surface")[1] ?? "";
const banned = [...table.matchAll(/^\| ([^|]+?) \|/gm)]
  .map((m) => (m[1] ?? "").trim())
  .filter((c) => c && c !== "Banned")
  .flatMap((c) => c.split(",").map((w) => w.trim()))
  .filter((w) => /^[a-z][a-z -]*$/i.test(w));

describe("vocabulary", () => {
  it("keeps banned words out of the OpenAPI document", async () => {
    const app = createApp(await loadProfile({ name: "dev" }));
    const text = await (await app.request("/api/v1/openapi.json")).text();
    const cleaned = text.replace(/\b(api|access|bearer)\s+tokens?\b/gi, " ");
    const pattern = new RegExp(`(?<![\\w:/-])(${banned.join("|")})s?(?![\\w-])`, "i");
    expect(banned.length).toBeGreaterThan(4);
    expect(cleaned).not.toMatch(pattern);
  });
});
