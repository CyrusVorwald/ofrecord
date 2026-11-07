import { describe, expect, it } from "vitest";
import { webhookEventGroups, webhookEventLabel, webhookEventTypes } from "./webhook-events";

describe("webhook events", () => {
  it("puts every event a webhook may ask for in exactly one group", () => {
    const listed = webhookEventGroups.flatMap((g) => g.events.map((e) => e.type));
    expect([...listed].sort()).toEqual([...webhookEventTypes].sort());
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("leaves out a Draft's event and a person's own preferences, which are theirs alone", () => {
    expect(webhookEventTypes).not.toContain("draft.changed");
    expect(webhookEventTypes).not.toContain("preferences.changed");
  });

  it("gives every event a plain name that is not its id", () => {
    for (const type of webhookEventTypes) expect(webhookEventLabel(type)).not.toContain("_");
    expect(webhookEventLabel("case.ended")).toBe("A case ended");
    expect(webhookEventLabel("unknown.thing")).toBe("unknown.thing");
  });
});
