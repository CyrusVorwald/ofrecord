import { afterEach, describe, expect, it } from "vitest";
import { DOCUMENT_HEADING, focusArrival, focusShown } from "./focus";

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
