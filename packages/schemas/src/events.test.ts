import { describe, expect, it } from "vitest";
import { eventTypes, privateEventTypes } from "./events.ts";

describe("privateEventTypes", () => {
  it("names the events that never leave OfRecord, each an event type", () => {
    expect(privateEventTypes).toEqual([
      "draft.changed",
      "preferences.changed",
      "meeting.changed",
      "transcript.changed",
      "context.changed",
      "brief.changed",
      "export.changed",
      "import.changed",
    ]);
    for (const type of privateEventTypes) expect(eventTypes).toContain(type);
  });
});
