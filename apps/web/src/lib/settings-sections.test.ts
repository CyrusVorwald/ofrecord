// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closedNow, opensNow, SETTINGS_SECTIONS } from "./settings-sections";

const components = join(import.meta.dirname, "../components");
/** Every component's source, its whitespace folded so a sentence wrapped across lines still reads whole. */
const sources = readdirSync(components, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".tsx") && !f.endsWith(".stories.tsx"))
  .map((f) => [f, readFileSync(join(components, f), "utf8").replace(/\s+/g, " ")] as const);

describe("a settings section's description", () => {
  it("is said once, under the section's heading (settings-layout.tsx), never again by its page", () => {
    expect(sources.length).toBeGreaterThan(100);
    const repeated = Object.entries(SETTINGS_SECTIONS).flatMap(([section, { description }]) =>
      sources
        .filter(([, source]) => source.includes(description.replace(/\s+/g, " ")))
        .map(([file]) => `${section}: ${file}`),
    );
    expect(repeated).toEqual([]);
  });
});

describe("a settings section that opens only with a feature", () => {
  it("does not open while native meetings are paused, by its address either (clarity critique)", () => {
    expect(opensNow("Calendar", false)).toBe(false);
    expect(opensNow("Calendar", true)).toBe(true);
    expect(opensNow("Notifications", false)).toBe(true);
  });

  it("sends a paused section's address elsewhere only once the description says it is paused", async () => {
    expect(await closedNow("Calendar", async () => false)).toBe(true);
    expect(await closedNow("Calendar", async () => true)).toBe(false);
    // The description unread: the page opens and says what failed, never an error at the address.
    expect(await closedNow("Calendar", () => Promise.reject(new Error("offline")))).toBe(false);
  });
});
