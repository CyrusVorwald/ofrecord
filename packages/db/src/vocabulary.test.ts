import { readdirSync, readFileSync } from "node:fs";
import { bannedPattern, bannedWords, findBannedWord } from "@ofrecord/glossary";
import { describe, expect, it } from "vitest";

/** Trigger messages can reach users through the API, so they carry no banned engine word (docs/glossary.md). */
describe("migration messages", () => {
  const banned = bannedWords();
  const pattern = bannedPattern(banned);
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));

  it("reads the banned list", () => {
    expect(banned.length).toBeGreaterThan(4);
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s raises only plain-language messages", (file) => {
    const sql = readFileSync(new URL(file, dir), "utf8");
    const messages = [...sql.matchAll(/RAISE EXCEPTION '([^']*)'/g)].map((m) => m[1] ?? "");
    for (const message of messages) expect(findBannedWord(message, pattern)).toBeNull();
  });
});
