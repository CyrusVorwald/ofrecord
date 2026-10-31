import { afterEach, describe, expect, it, vi } from "vitest";
import { chooseFirstOnEnter, passEscapeWhenClosed } from "./combobox-keys";

/** A combobox field and its list of `rows`, the field highlighting `highlighted` if named. */
function field(rows: string[], { expanded = true, highlighted = "" } = {}) {
  const list = document.createElement("div");
  list.id = "list";
  list.setAttribute("role", "listbox");
  for (const row of rows) {
    const option = document.createElement("div");
    option.setAttribute("role", "option");
    option.textContent = row;
    list.append(option);
  }
  const input = document.createElement("input");
  input.setAttribute("aria-expanded", String(expanded));
  input.setAttribute("aria-controls", "list");
  if (highlighted) input.setAttribute("aria-activedescendant", highlighted);
  document.body.append(input, list);
  return { input, list };
}

/** A key event as Base UI hands it to the part's handler. */
const keyOn = (input: HTMLElement, key: string) => ({
  key,
  currentTarget: input,
  preventBaseUIHandler: vi.fn(),
  preventDefault: vi.fn(),
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("chooseFirstOnEnter", () => {
  it("chooses the first row shown when none is highlighted", () => {
    const { input, list } = field(["Vendor", "Vendor & Co"]);
    const chosen = vi.fn();
    list.firstElementChild?.addEventListener("click", chosen);
    const event = keyOn(input, "Enter");
    chooseFirstOnEnter(event as never);
    expect(chosen).toHaveBeenCalledOnce();
    expect(event.preventBaseUIHandler).toHaveBeenCalled();
  });

  it("leaves Enter to Base UI when a row is highlighted, and does nothing with no row shown", () => {
    const highlighted = keyOn(field(["Vendor"], { highlighted: "row" }).input, "Enter");
    chooseFirstOnEnter(highlighted as never);
    expect(highlighted.preventBaseUIHandler).not.toHaveBeenCalled();
    document.body.innerHTML = "";
    const empty = keyOn(field([]).input, "Enter");
    chooseFirstOnEnter(empty as never);
    expect(empty.preventBaseUIHandler).not.toHaveBeenCalled();
  });
});

describe("passEscapeWhenClosed", () => {
  it("passes Escape on once the list is closed or closing, and leaves it to the open list", () => {
    const closed = keyOn(field(["Text"], { expanded: false }).input, "Escape");
    passEscapeWhenClosed(closed as never);
    expect(closed.preventBaseUIHandler).toHaveBeenCalled();
    document.body.innerHTML = "";
    const open = keyOn(field(["Text"]).input, "Escape");
    passEscapeWhenClosed(open as never);
    expect(open.preventBaseUIHandler).not.toHaveBeenCalled();
  });
});
