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
  it("reads navigator.platform first, as an emulated device leaves it naming the host", async () => {
    expect(await appleOn({ platform: "MacIntel", userAgentData: { platform: "Windows" } })).toBe(
      true,
    );
    expect(await appleOn({ platform: "Linux x86_64", userAgentData: { platform: "macOS" } })).toBe(
      false,
    );
    expect(await appleOn({ platform: "MacIntel" })).toBe(true);
    expect(await appleOn({ platform: "iPhone" })).toBe(true);
    expect(await appleOn({ platform: "Win32" })).toBe(false);
    expect(await appleOn({ platform: "Linux x86_64" })).toBe(false);
  });

  it("reads the client hints, in any case, where navigator.platform is empty", async () => {
    expect(await appleOn({ platform: "", userAgentData: { platform: "macOS" } })).toBe(true);
    expect(await appleOn({ platform: "", userAgentData: { platform: "Windows" } })).toBe(false);
    expect(await appleOn({ platform: "" })).toBe(false);
  });
});
