import { beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "../testing/render.tsx";
import { belowMd, md, useMediaQuery } from "./use-media-query.ts";

beforeEach(async () => {
  await page.viewport(1024, 768);
});

/** A frame `width` wide holding this page's styles and one element below `md` sizes to 44 px. */
function frameAt(width: string) {
  const frame = document.body.appendChild(document.createElement("iframe"));
  frame.style.width = width;
  frame.style.height = "100px";
  frame.style.border = "0";
  const inner = frame.contentDocument as Document;
  for (const style of document.querySelectorAll("style")) inner.head.append(style.cloneNode(true));
  const probe = inner.body.appendChild(inner.createElement("div"));
  probe.className = "max-md:min-h-11";
  const win = frame.contentWindow as Window;
  return { win, phone: win.getComputedStyle(probe).minHeight === "44px", frame };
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
