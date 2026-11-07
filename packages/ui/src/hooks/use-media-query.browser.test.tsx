import { beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "../testing/render.tsx";
import { belowMd, md, useMediaQuery } from "./use-media-query.ts";

beforeEach(async () => {
  await page.viewport(1024, 768);
});

/**
 * A frame `width` wide holding this page's styles and one element padded 8 px below `md`, by a class
 * a menu's sheet uses, since the stylesheet builds only the classes its sources name.
 */
function frameAt(width: string) {
  const frame = document.body.appendChild(document.createElement("iframe"));
  frame.style.width = width;
  frame.style.height = "100px";
  frame.style.border = "0";
  const inner = frame.contentDocument as Document;
  for (const style of document.querySelectorAll("style")) inner.head.append(style.cloneNode(true));
  const probe = inner.body.appendChild(inner.createElement("div"));
  probe.className = "max-md:p-2";
  const win = frame.contentWindow as Window;
  return { win, phone: win.getComputedStyle(probe).paddingTop === "8px", frame };
}

describe("a media query read in script", () => {
  // A frame's width snaps to whole device pixels at this device scale, so the two sides of 768 px
  // are what a test can draw; at a fractional width (a zoomed page) the range in rem is what keeps
  // script and stylesheet together, where (max-width: 767px) leaves 767.5 px to neither.
  it("agrees with the stylesheet's max-md on each side of 768 px", () => {
    for (const [width, phone] of [
      ["767px", true],
      ["768px", false],
    ] as const) {
      const at = frameAt(width);
      expect(at.phone).toBe(phone);
      expect(at.win.matchMedia(belowMd).matches).toBe(phone);
      expect(at.win.matchMedia(md).matches).toBe(!phone);
      at.frame.remove();
    }
  });

  // The two sides of 768 px read the same under the older (max-width: 767px), so this is the line
  // that fails if script and stylesheet part: the query is the stylesheet's own condition.
  it("is the condition the stylesheet's max-md is written with", () => {
    // Every media rule holding the class, whether the class is inside it or it inside the class.
    const conditions: string[] = [];
    const walk = (rules: CSSRuleList, inClass: boolean) => {
      for (const rule of rules) {
        const here =
          inClass || (rule instanceof CSSStyleRule && rule.selectorText.includes("max-md"));
        if (rule instanceof CSSMediaRule && (here || rule.cssText.includes("max-md")))
          conditions.push(rule.conditionText);
        if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules, here);
      }
    };
    for (const sheet of document.styleSheets) walk(sheet.cssRules, false);
    expect(new Set(conditions)).toEqual(new Set([belowMd]));
  });

  it("follows the window as it is resized", async () => {
    function Width() {
      return <output>{useMediaQuery(belowMd, false) ? "phone" : "wide"}</output>;
    }
    const { container } = await render(<Width />);
    expect(container.textContent).toBe("wide");
    await page.viewport(390, 844);
    await expect.poll(() => container.textContent).toBe("phone");
    await page.viewport(1024, 768);
    await expect.poll(() => container.textContent).toBe("wide");
  });
});
