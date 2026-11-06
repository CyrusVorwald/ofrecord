import { afterEach, describe, expect, it, vi } from "vitest";

/** Whether the platform reads as Apple's on a browser that reports `navigator` so. */
async function appleOn(navigator: { platform: string; userAgentData?: { platform: string } }) {
  vi.stubGlobal("navigator", navigator);
  vi.resetModules();
  return (await import("./platform")).apple;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apple", () => {
  it("reads the client hints first, where the browser has them", async () => {
    expect(await appleOn({ platform: "Linux x86_64", userAgentData: { platform: "macOS" } })).toBe(
      true,
    );
    expect(await appleOn({ platform: "MacIntel", userAgentData: { platform: "Windows" } })).toBe(
      false,
    );
  });

  it("reads navigator.platform, in any case, where the client hints are missing or empty", async () => {
    expect(await appleOn({ platform: "MacIntel" })).toBe(true);
    expect(await appleOn({ platform: "iPhone" })).toBe(true);
    expect(await appleOn({ platform: "macintel", userAgentData: { platform: "" } })).toBe(true);
    expect(await appleOn({ platform: "Win32" })).toBe(false);
    expect(await appleOn({ platform: "Linux x86_64" })).toBe(false);
    expect(await appleOn({ platform: "" })).toBe(false);
  });
});
