import * as React from "react";

/** How many mounted sheets want the variables; the last to go takes them off. */
let users = 0;

const set = () => {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  root.style.setProperty("--vvh", `${viewport.height}px`);
  root.style.setProperty("--vv-top", `${viewport.offsetTop}px`);
};

/**
 * While `enabled`, the visual viewport's height and top as `--vvh` and `--vv-top` on the document,
 * so a sheet sized from them stays above the on-screen keyboard: iOS Safari keeps the layout
 * viewport when the keyboard opens and pans the visual one, which `dvh` does not follow. Counted
 * across users: a combobox's sheet closing over a form's sheet leaves the form's sizing in place
 * (eow-d review).
 */
export function useVisualViewport(enabled: boolean) {
  React.useEffect(() => {
    const viewport = window.visualViewport;
    if (!enabled || !viewport) return;
    users += 1;
    if (users === 1) {
      set();
      viewport.addEventListener("resize", set);
      viewport.addEventListener("scroll", set);
    }
    return () => {
      users -= 1;
      if (users > 0) return;
      viewport.removeEventListener("resize", set);
      viewport.removeEventListener("scroll", set);
      const root = document.documentElement;
      root.style.removeProperty("--vvh");
      root.style.removeProperty("--vv-top");
    };
  }, [enabled]);
}
