import { describe, expect, it } from "vitest";
import { TOGGLE } from "@/components/assistant/assistant-panel";
import { INSIGHTS_KEY } from "@/components/insights/list-insights";

// Off a Mac, a chord the browser owns moves from Ctrl to Alt (review ruling 5); jsdom's platform
// is not Apple's.
describe("the keys a browser owns with Ctrl, off a Mac (f-20)", () => {
  it("opens Insights with Alt Shift I, never Ctrl Shift I, the browser's developer tools", () => {
    expect(INSIGHTS_KEY).toMatchObject({ key: "i", alt: true, shift: true });
    expect(INSIGHTS_KEY.mod).toBeUndefined();
  });

  it("opens the assistant with Alt J, never Ctrl J, the browser's Downloads", () => {
    expect(TOGGLE).toMatchObject({ key: "j", alt: true });
    expect(TOGGLE.mod).toBeUndefined();
  });
});
