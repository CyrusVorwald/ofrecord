import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * Runs a hook inside a component in jsdom and keeps its latest result, the few lines a hook's test
 * needs; @testing-library/react would bring a package for them.
 */
export function renderHook<P, T>(
  hook: (props: P) => T,
  props: P,
  wrap: (children: ReactNode) => ReactNode = (children) => children,
) {
  const result = { current: undefined as T };
  function Probe({ props }: { props: P }) {
    result.current = hook(props);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (next: P) => act(() => root.render(wrap(<Probe props={next} />)));
  render(props);
  return { result, rerender: render, unmount: () => act(() => root.unmount()) };
}
