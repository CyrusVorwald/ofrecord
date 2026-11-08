import { describe, expect, it } from "vitest";
import { TOGGLE } from "@/components/assistant/assistant-panel";
import { INSIGHTS_KEY } from "@/components/insights/list-insights";
import { EXPAND_KEY } from "@/lib/actions";

// Off a Mac, a chord the browser owns moves from Ctrl to Alt (review ruling 5); jsdom's platform
// is not Apple's.
describe("the keys a browser owns with Ctrl, off a Mac (f-20)", () => {
  it("opens Insights with Alt I, never Ctrl Shift I, the developer tools, or Alt Shift I, the feedback form", () => {
    expect(INSIGHTS_KEY).toMatchObject({ key: "i", alt: true, display: "Alt I", aria: "Alt+I" });
    expect(INSIGHTS_KEY.mod).toBeUndefined();
    expect(INSIGHTS_KEY.shift).toBeUndefined();
  });

  it("expands with Alt Shift K, never Ctrl Shift F, Firefox's Add-ons Manager", () => {
    expect(EXPAND_KEY).toMatchObject({ key: "k", alt: true, shift: true, aria: "Alt+Shift+K" });
    expect(EXPAND_KEY.mod).toBeUndefined();
    expect(EXPAND_KEY.ctrl).toBeUndefined();
  });

  it("opens the assistant with Alt J, never Ctrl J, the browser's Downloads", () => {
    expect(TOGGLE).toMatchObject({ key: "j", alt: true });
    expect(TOGGLE.mod).toBeUndefined();
  });
});
