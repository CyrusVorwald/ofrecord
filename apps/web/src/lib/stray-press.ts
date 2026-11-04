import { useEffect, useRef } from "react";

// On a phone a menu item acts as the finger lifts, and the click that follows lands on whatever
// the layer it opened put under the finger: its act, its Cancel, its close. A layer that opened
// from a pointer's release ignores clicks on its controls for a moment, until a press begins
// inside it. Activation by a key always passes, and so does a click when the layer opened by a key
// or by assistive technology, since no pointer was lifted (docs/client-architecture.md, Layers,
// not reveals). Nothing here reads a click's `detail` or asks for a `pointerdown` first.

/** How long after opening from a pointer's release a layer ignores clicks on its controls. */
const STRAY_MS = 300;
/** A release this recent opened the layer. */
export const OPENED_BY_RELEASE_MS = 300;
/** A click this soon after a key is that key's activation. */
export const KEY_MS = 100;

let lastRelease = Number.NEGATIVE_INFINITY;
let lastKey = Number.NEGATIVE_INFINITY;

if (typeof document !== "undefined") {
  document.addEventListener("pointerup", (event) => (lastRelease = event.timeStamp), true);
  document.addEventListener("keydown", (event) => (lastKey = event.timeStamp), true);
}

/**
 * Props for a layer's popup while it is `open`: a click on any of its controls is dropped while it
 * is a pointer's stray from the press that opened it.
 */
export function useStrayGuard(open: boolean) {
  const armedUntil = useRef(0);
  useEffect(() => {
    const now = performance.now();
    armedUntil.current = open && now - lastRelease < OPENED_BY_RELEASE_MS ? now + STRAY_MS : 0;
  }, [open]);
  return {
    onPointerDownCapture: () => {
      armedUntil.current = 0;
    },
    onClickCapture: (event: {
      timeStamp: number;
      preventDefault(): void;
      stopPropagation(): void;
    }) => {
      if (event.timeStamp >= armedUntil.current || event.timeStamp - lastKey < KEY_MS) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
