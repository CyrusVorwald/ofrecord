/// <reference types="vite/client" />
// The browser tests' one way in: the page styled as the app is, and each test's renders gone after it.
// globals.css leaves test files out of Tailwind's sources, so a class only a test names never builds:
// size what a test lays out with an inline style, not a utility class.
import "../styles/globals.css";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach } from "vitest";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mounted: { root: Root; container: HTMLElement }[] = [];

/** Renders `node` into the page, as the browser tests' one way in; `rerender` replaces it. */
export async function render(node: ReactNode) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => root.render(node));
  return {
    container,
    rerender: (next: ReactNode) => act(async () => root.render(next)),
  };
}

/** Presses a key on whatever has focus, as a reader does, and lets React apply what it changes. */
export async function press(key: string) {
  const { userEvent } = await import("vitest/browser");
  await act(async () => userEvent.keyboard(key));
}

/** Moves focus to `element`, as a reader's Tab does, and lets React apply what it changes. */
export async function focus(element: HTMLElement | null) {
  await act(async () => element?.focus());
}

afterEach(() => {
  for (const { root, container } of mounted.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});
