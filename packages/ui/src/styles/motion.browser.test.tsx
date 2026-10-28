import { describe, expect, it } from "vitest";
import { Skeleton } from "../components/skeleton.tsx";
import { Spinner } from "../components/spinner.tsx";
import { render } from "../testing/render.tsx";

const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));

describe("a reader who asks for reduced motion", () => {
  // The browser project emulates `prefers-reduced-motion: reduce` (vitest.config.ts).
  it("sees no animation running, an endless one included, a frame after it starts", async () => {
    await render(
      <>
        <Spinner />
        <Skeleton className="h-4 w-20" />
      </>,
    );
    await frame();
    await frame();
    expect(document.getAnimations().filter((a) => a.playState === "running")).toEqual([]);
  });
});
