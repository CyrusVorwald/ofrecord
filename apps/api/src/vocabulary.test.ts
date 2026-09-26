import { createDb } from "@ofrecord/db";
import { bannedPattern, bannedWords, findBannedWord } from "@ofrecord/glossary";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";

/** Generated documents count as user-facing: the OpenAPI output must not contain banned engine words. */
describe("vocabulary", () => {
  it("keeps banned words out of the OpenAPI document", async () => {
    const banned = bannedWords();
    const profile = await loadProfile({ name: "dev", env: {} });
    const { app } = createApp({ profile, db: createDb(profile.databaseUrl).db });
    const text = await (await app.request("/api/v1/openapi.json")).text();
    expect(banned.length).toBeGreaterThan(4);
    expect(findBannedWord(text, bannedPattern(banned))).toBeNull();
  });
});
