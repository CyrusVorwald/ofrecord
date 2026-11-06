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
  it("reads the platform the browser's client hints report before the older field", async () => {
    expect(await appleOn({ platform: "Linux x86_64", userAgentData: { platform: "macOS" } })).toBe(
      true,
    );
    expect(await appleOn({ platform: "MacIntel", userAgentData: { platform: "Windows" } })).toBe(
      false,
    );
  });

  it("reads the older field where the hints are missing or say nothing", async () => {
    expect(await appleOn({ platform: "MacIntel" })).toBe(true);
    expect(await appleOn({ platform: "iPhone" })).toBe(true);
    expect(await appleOn({ platform: "MacIntel", userAgentData: { platform: "" } })).toBe(true);
    expect(await appleOn({ platform: "Win32" })).toBe(false);
    expect(await appleOn({ platform: "Linux x86_64" })).toBe(false);
  });
});
