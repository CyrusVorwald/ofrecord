import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@/testing/render-hook";
import {
  DOCUMENT_HEADING,
  focusArrival,
  focusShown,
  keepInView,
  navigationOpener,
  noteNavigationStart,
  useFocusKept,
} from "./focus";

const shown = (element: HTMLElement) => {
  element.checkVisibility = () => true;
  element.tabIndex = -1;
  return element;
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("focusShown", () => {
  it("does nothing in a browser without checkVisibility", () => {
    const main = document.createElement("main");
    main.id = "main";
    document.body.append(main);
    expect("checkVisibility" in main).toBe(false);
    expect(() => focusShown(main)).not.toThrow();
  });

  it("passes over an element inside an inert part of the page", () => {
    const covered = document.createElement("div");
    covered.setAttribute("inert", "");
    const intended = shown(document.createElement("button"));
    covered.append(intended);
    const heading = shown(document.createElement("h2"));
    heading.id = DOCUMENT_HEADING;
    document.body.append(covered, heading);
    focusShown(intended);
    expect(document.activeElement).toBe(heading);
  });
});

describe("focusArrival", () => {
  const page = () => {
    const main = shown(document.createElement("main"));
    main.id = "main";
    const heading = shown(document.createElement("h1"));
    heading.id = "record-heading";
    main.append(heading);
    document.body.append(main);
    return { main, heading };
  };

  it("puts focus left on the body on the name the page opens on, else on the page's content", () => {
    const { main, heading } = page();
    focusArrival(false);
    expect(document.activeElement).toBe(heading);
    heading.remove();
    (document.activeElement as HTMLElement).blur();
    focusArrival(true);
    expect(document.activeElement).toBe(main);
  });

  it("takes it from a menu or sheet closing on another page, and leaves it anywhere else", () => {
    const { heading } = page();
    const closing = document.createElement("div");
    closing.setAttribute("data-ending-style", "");
    const item = shown(document.createElement("button"));
    closing.append(item);
    const other = shown(document.createElement("button"));
    document.body.append(closing, other);
    other.focus();
    focusArrival(true);
    expect(document.activeElement).toBe(other);
    item.focus();
    focusArrival(false);
    expect(document.activeElement).toBe(item);
    focusArrival(true);
    expect(document.activeElement).toBe(heading);
  });
});

describe("useFocusKept", () => {
  const row = () => {
    const element = shown(document.createElement("a"));
    element.id = "row";
    document.body.append(element);
    return element;
  };

  it("puts focus back on a row drawn anew while focus is on the body, until its time is up", () => {
    vi.useFakeTimers();
    const hook = renderHook(() => useFocusKept(2000), undefined);
    act(() => hook.result.current("row"));
    // The row is drawn anew: focus fell to the body, and the next render puts it back.
    hook.rerender(undefined);
    expect(document.activeElement).toBe(document.body);
    const drawn = row();
    hook.rerender(undefined);
    expect(document.activeElement).toBe(drawn);
    // Once the reader has moved on, it stays where they put it.
    const other = shown(document.createElement("button"));
    document.body.append(other);
    other.focus();
    hook.rerender(undefined);
    expect(document.activeElement).toBe(other);
    // Past its time, a row drawn anew is left alone.
    drawn.remove();
    other.blur();
    vi.advanceTimersByTime(2001);
    hook.rerender(undefined);
    const again = row();
    hook.rerender(undefined);
    expect(document.activeElement).not.toBe(again);
    hook.unmount();
    vi.useRealTimers();
  });
});

/**
 * A document's way back is the control that asked for it, even when the navigation hid that control
 * and focus fell elsewhere before the document's view mounted (work.spec.ts, Escape from a file).
 */
describe("navigationOpener", () => {
  it("names what had focus as the navigation began while it is in the page", () => {
    const link = shown(document.createElement("a"));
    const row = shown(document.createElement("a"));
    document.body.append(link, row);
    link.focus();
    noteNavigationStart();
    row.focus();
    expect(navigationOpener()).toBe(link);
  });

  it("falls back to what has focus now once that control has gone", () => {
    const link = shown(document.createElement("a"));
    const heading = shown(document.createElement("h2"));
    document.body.append(link, heading);
    link.focus();
    noteNavigationStart();
    link.remove();
    heading.focus();
    expect(navigationOpener()).toBe(heading);
  });
});

describe("keepInView", () => {
  const watching = new Set<object>();
  class Observer {
    constructor(_bring: () => void) {
      watching.add(this);
    }
    observe() {}
    disconnect() {
      watching.delete(this);
    }
  }

  it("keeps one watch per element, a second asking stopping the first, and the reader moving anywhere ends it", () => {
    vi.stubGlobal("ResizeObserver", Observer);
    const body = document.body.appendChild(document.createElement("section"));
    const element = body.appendChild(document.createElement("div"));
    keepInView(element, body);
    keepInView(element, body);
    expect(watching.size).toBe(1);
    window.dispatchEvent(new Event("wheel"));
    expect(watching.size).toBe(0);
    vi.unstubAllGlobals();
  });
});
