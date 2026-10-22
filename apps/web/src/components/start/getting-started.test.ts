import { describe, expect, it } from "vitest";
import { startSteps } from "./getting-started";

describe("getting started (wave 7, CMP-5)", () => {
  it("ticks each step from what the organization has, and offers a step only once what it needs is done", () => {
    const none = startSteps({
      project_slug: null,
      process: false,
      invited: false,
      case_started: false,
    });
    expect(none.map((s) => [s.id, s.done, s.link !== undefined])).toEqual([
      ["project", false, true],
      ["process", false, false],
      ["invite", false, true],
      ["case", false, false],
    ]);
    const ready = startSteps({
      project_slug: "purchasing",
      process: true,
      invited: true,
      case_started: false,
    });
    expect(ready.map((s) => s.done)).toEqual([true, true, true, false]);
    expect(ready.at(-1)?.link).toEqual({
      to: "/projects/$projectSlug/cases/new",
      params: { projectSlug: "purchasing" },
    });
  });
});
