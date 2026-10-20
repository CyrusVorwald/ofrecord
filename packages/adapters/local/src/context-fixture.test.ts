import { fileURLToPath } from "node:url";
import { contextSourceContract } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { fixtureContextSource, fixtureContextUrl, readContextFixture } from "./context-fixture.ts";

const file = fileURLToPath(new URL("../../../../dev/context-items.json", import.meta.url));

contextSourceContract("fixture teams", async () => {
  const items = await readContextFixture(file);
  const first = items.find((i) => i.source === "teams") as (typeof items)[number];
  const source = fixtureContextSource("teams", ["chat_thread"], items);
  return {
    source,
    account: null,
    item: { url: fixtureContextUrl("teams", first.id), externalId: first.id },
    missingUrl: fixtureContextUrl("teams", "no-such-thread"),
    foreignUrl: fixtureContextUrl("outlook", first.id),
    remove: async () => source.remove(first.id),
  };
});

describe("the context fixture file", () => {
  it("holds items of Teams, Outlook, and Slack, each of its app's kinds", async () => {
    const items = await readContextFixture(file);
    const sources = new Set(items.map((i) => i.source));
    expect([...sources].sort()).toEqual(["outlook", "slack", "teams"]);
    expect(items.some((i) => i.outside)).toBe(true);
  });
});
