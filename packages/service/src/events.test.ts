import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { eventType, eventTypes } from "./events.ts";

describe("event types", () => {
  it("are each named in the Events section of docs/api-surface.md", () => {
    const doc = readFileSync(join(import.meta.dirname, "../../../docs/api-surface.md"), "utf8");
    const section = /### Events\n([\s\S]*?)\n## /.exec(doc)?.[1] ?? "";
    const phase1 = /^Phase 1:.*$/m.exec(section)?.[0] ?? "";
    expect(phase1).not.toBe("");
    expect(eventTypes.filter((type) => !phase1.includes(`\`${type}\``))).toEqual([]);
    expect(new Set(eventTypes).size).toBe(eventTypes.length);
  });

  it("refuses a type that is not on the list", () => {
    expect(eventType("case.ended")).toBe("case.ended");
    expect(() => eventType("case.exploded")).toThrow("is not a known event type.");
  });
});
