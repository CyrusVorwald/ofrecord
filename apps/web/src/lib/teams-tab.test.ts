import { describe, expect, it, vi } from "vitest";
import { fromTeams, tabTarget, withTimeout } from "./teams-tab";

describe("the Teams tab", () => {
  it("runs Teams' sign-on only for the load the manifest marks, never by whether it is framed (ET-12)", () => {
    expect(fromTeams("teams")).toBe(true);
    expect(fromTeams(undefined)).toBe(false);
    expect(fromTeams("other")).toBe(false);
  });

  it("goes to the feed entry's page when it is OfRecord's own, else the tab Teams opened", () => {
    expect(tabTarget("work", "/projects/p/cases/c?requirement=approval&via=teams")).toBe(
      "/projects/p/cases/c?requirement=approval&via=teams",
    );
    expect(tabTarget("inbox", undefined)).toBe("/inbox");
    expect(tabTarget("work", "")).toBe("/work");
    for (const elsewhere of [
      "//evil.test/x",
      "https://evil.test/",
      "/auth/sign-out",
      "/api/v1/x",
      "/teams",
    ])
      expect(tabTarget("work", elsewhere)).toBe("/work");
  });

  it("gives Teams a deadline to answer, after which the tab is outside Teams", async () => {
    vi.useFakeTimers();
    const late = withTimeout(new Promise(() => {}), 3000);
    vi.advanceTimersByTime(3000);
    await expect(late).rejects.toThrow("timeout");
    vi.useRealTimers();
    await expect(withTimeout(Promise.resolve(1), 3000)).resolves.toBe(1);
  });
});
