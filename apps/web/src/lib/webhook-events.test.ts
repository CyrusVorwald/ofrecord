import { eventTypes, privateEventTypes } from "@ofrecord/schemas/events";
import { describe, expect, it } from "vitest";
import { webhookEventGroups, webhookEventLabel, webhookEventTypes } from "./webhook-events";

describe("webhook events", () => {
  it("puts every event a webhook may ask for in exactly one group", () => {
    const listed = webhookEventGroups.flatMap((g) => g.events.map((e) => e.type));
    expect([...listed].sort()).toEqual([...webhookEventTypes].sort());
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("leaves out every event that never leaves OfRecord, and only those", () => {
    for (const type of privateEventTypes) expect(webhookEventTypes).not.toContain(type);
    expect(webhookEventTypes.length + privateEventTypes.length).toBe(eventTypes.length);
  });

  it("gives every event a plain name that is not its id", () => {
    for (const type of webhookEventTypes) expect(webhookEventLabel(type)).not.toContain("_");
    expect(webhookEventLabel("case.ended")).toBe("A case ended");
    expect(webhookEventLabel("unknown.thing")).toBe("unknown.thing");
  });
});
