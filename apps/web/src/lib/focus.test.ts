import { afterEach, describe, expect, it } from "vitest";
import { DOCUMENT_HEADING, focusShown } from "./focus";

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
