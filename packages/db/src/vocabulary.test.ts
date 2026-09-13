import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Trigger messages can reach users through the API, so they carry no banned engine word (docs/glossary.md). */
describe("migration messages", () => {
  const glossary = readFileSync(new URL("../../../docs/glossary.md", import.meta.url), "utf8");
  const section = glossary.split("## Words that never appear on a user-facing surface")[1] ?? "";
  const banned = [...section.matchAll(/^\| ([^|]+?) \|/gm)]
    .map((m) => (m[1] ?? "").trim())
    .filter((cell) => cell && cell !== "Banned")
    .flatMap((cell) => cell.split(",").map((w) => w.trim()))
    .filter((w) => /^[a-z][a-z -]*$/i.test(w));
  const pattern = new RegExp(`\\b(${banned.join("|")})s?\\b`, "i");
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));

  it("reads the banned list", () => {
    expect(banned.length).toBeGreaterThan(4);
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s raises only plain-language messages", (file) => {
    const sql = readFileSync(new URL(file, dir), "utf8");
    const messages = [...sql.matchAll(/RAISE EXCEPTION '([^']*)'/g)].map((m) => m[1] ?? "");
    for (const message of messages) expect(message).not.toMatch(pattern);
  });
});
