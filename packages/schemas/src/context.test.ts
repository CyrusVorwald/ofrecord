import { describe, expect, it } from "vitest";
import {
  calendarProviders,
  contextShapes,
  contextShapeWords,
  contextSources,
  contextSourceWords,
  groupBySource,
  isCalendarProvider,
} from "./context.ts";

describe("context vocabulary", () => {
  it("names every shape as its app and kind", () => {
    expect(contextShapes).toContain("teams.chat_thread");
    expect(contextShapes).toContain("outlook.mail_thread");
    // An Outlook calendar event a search found attaches as a meeting from Outlook (slice K2).
    expect(contextShapes).toContain("outlook.meeting");
    expect(contextShapes).not.toContain("slack.meeting");
    expect(contextShapeWords("teams.chat_thread")).toBe("Microsoft Teams chat");
    expect(contextShapeWords("outlook.mail_thread")).toBe("Outlook mail");
    expect(new Set(contextShapes).size).toBe(contextShapes.length);
  });

  it("words every source", () => {
    for (const s of contextSources) expect(contextSourceWords[s]).toMatch(/^[A-Z]/);
  });

  it("groups by app in the fixed order, newest first, leaving no empty group", () => {
    const groups = groupBySource([
      { id: "1", source: "outlook", occurred_at: "2026-10-01T00:00:00.000Z" },
      { id: "2", source: "teams", occurred_at: "2026-10-02T00:00:00.000Z" },
      { id: "3", source: "outlook", occurred_at: "2026-10-03T00:00:00.000Z" },
      { id: "4", source: "acme", occurred_at: "2026-10-04T00:00:00.000Z" },
    ]);
    expect(groups.map((g) => g.source)).toEqual(["teams", "outlook", "acme"]);
    expect(groups[1]?.items.map((i) => i.id)).toEqual(["3", "1"]);
    expect(groups[1]?.words).toBe("Outlook");
    expect(groups[2]?.words).toBe("acme");
    expect(groupBySource([])).toEqual([]);
  });
});

describe("isCalendarProvider", () => {
  it("knows each provider OfRecord connects, and no other name", () => {
    for (const provider of calendarProviders) expect(isCalendarProvider(provider)).toBe(true);
    expect(isCalendarProvider("dropbox")).toBe(false);
  });
});
