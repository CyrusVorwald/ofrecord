import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetBrowser } from "./remembered";
import { applyTheme, drawsDark, THEME_KEY, themeScript } from "./theme";

// The reader's theme (owner, 24 October): light, dark, or their system's, drawn before first paint.

/** The system asks for dark, or not, as `matchMedia` answers. */
function systemDark(dark: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: dark, addEventListener: () => {}, removeEventListener: () => {} })),
  );
}

/** Runs the head script as the document's first script would. */
const runHead = () => new Function(themeScript)();

describe("the theme", () => {
  afterEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    delete document.documentElement.dataset.theme;
  });

  it("draws dark for Dark, light for Light, and the system's for System", () => {
    expect([drawsDark("dark", false), drawsDark("light", true)]).toEqual([true, false]);
    expect([drawsDark("system", true), drawsDark("system", false)]).toEqual([true, false]);
  });

  it("draws the first paint in the theme this browser kept, the system's when none", () => {
    systemDark(true);
    runHead();
    expect(document.documentElement.dataset.theme).toBe("system");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    localStorage.setItem(THEME_KEY, "light");
    runHead();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    systemDark(false);
    localStorage.setItem(THEME_KEY, "dark");
    runHead();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    // Anything else kept reads as the system's.
    localStorage.setItem(THEME_KEY, "sepia");
    runHead();
    expect(document.documentElement.dataset.theme).toBe("system");
  });

  it("applies a choice at once and keeps it for the next first paint", () => {
    systemDark(false);
    applyTheme("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
    applyTheme("system");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.dataset.theme).toBe("system");
  });

  it("forgets the kept theme as the person signs out, so the next one here gets their own (review N11)", () => {
    systemDark(false);
    applyTheme("dark");
    forgetBrowser();
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    runHead();
    expect(document.documentElement.dataset.theme).toBe("system");
  });
});
