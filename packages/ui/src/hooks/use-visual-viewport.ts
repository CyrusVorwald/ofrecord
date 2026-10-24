import * as React from "react";

/**
 * While `enabled`, the visual viewport's height and top as `--vvh` and `--vv-top` on the document,
 * so a sheet sized from them stays above the on-screen keyboard: iOS Safari keeps the layout
 * viewport when the keyboard opens and pans the visual one, which `dvh` does not follow.
 */
export function useVisualViewport(enabled: boolean) {
  React.useEffect(() => {
    const viewport = window.visualViewport;
    if (!enabled || !viewport) return;
    const root = document.documentElement;
    const set = () => {
      root.style.setProperty("--vvh", `${viewport.height}px`);
      root.style.setProperty("--vv-top", `${viewport.offsetTop}px`);
    };
    set();
    viewport.addEventListener("resize", set);
    viewport.addEventListener("scroll", set);
    return () => {
      viewport.removeEventListener("resize", set);
      viewport.removeEventListener("scroll", set);
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--vv-top");
    };
  }, [enabled]);
}
