import { createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { type Entry, isCase, isList, listBehind, noteArrival, stepsToList } from "./back";
import { installEntryMemory } from "./entry-memory";

const entry = (pathname: string, key: string, index: number): Entry => ({
  pathname,
  state: { __TSR_key: key, __TSR_index: index },
});
const none = () => undefined;
const caseAt = (key: string, index: number) => entry("/projects/p/cases/c1", key, index);

describe("isList and isCase", () => {
  it("knows My work and a case list from a case", () => {
    expect(isList("/work")).toBe(true);
    expect(isList("/projects/p/cases")).toBe(true);
    expect(isList("/projects/p/cases/c1")).toBe(false);
    expect(isCase("/projects/p/cases/c1")).toBe(true);
    expect(isCase("/projects/p/cases/new")).toBe(false);
    expect(isCase("/projects/p/cases")).toBe(false);
  });
});

describe("listBehind", () => {
  it("is the list's entry when a case opens from it", () => {
    expect(listBehind(entry("/projects/p/cases", "l", 3), caseAt("c", 4), none)).toBe(3);
    expect(listBehind(entry("/work", "w", 1), caseAt("c", 2), none)).toBe(1);
  });

  it("carries over to the same case's next entry, as a requirement opens", () => {
    const known = (key: string) => (key === "c" ? 3 : undefined);
    expect(listBehind(caseAt("c", 4), caseAt("r", 5), known)).toBe(3);
    // Replaced in place.
    expect(listBehind(caseAt("c", 4), caseAt("r", 4), known)).toBe(3);
  });

  it("is none arriving back, from elsewhere, or not on a case", () => {
    expect(listBehind(entry("/projects/p/cases", "l", 5), caseAt("c", 4), none)).toBeUndefined();
    expect(listBehind(entry("/settings", "s", 3), caseAt("c", 4), none)).toBeUndefined();
    expect(listBehind(undefined, caseAt("c", 4), none)).toBeUndefined();
    expect(
      listBehind(entry("/work", "w", 1), entry("/projects/p/cases", "l", 2), none),
    ).toBeUndefined();
  });
});

describe("stepsToList", () => {
  it("counts back to the list a case was opened from, through its requirements", () => {
    noteArrival(entry("/projects/p/cases", "list-1", 7), caseAt("case-1", 8));
    noteArrival(caseAt("case-1", 8), caseAt("req-1", 9));
    expect(stepsToList({ __TSR_key: "case-1", __TSR_index: 8 })).toBe(-1);
    expect(stepsToList({ __TSR_key: "req-1", __TSR_index: 9 })).toBe(-2);
  });

  it("is none for a case opened by its address", () => {
    noteArrival(undefined, caseAt("direct", 0));
    expect(stepsToList({ __TSR_key: "direct", __TSR_index: 0 })).toBeUndefined();
  });
});

describe("a case's entry replaced", () => {
  it("still knows the list the case was opened from", () => {
    const history = createMemoryHistory({ initialEntries: ["/projects/p/cases"] });
    const uninstall = installEntryMemory(history);
    const here = (): Entry => ({
      pathname: history.location.pathname,
      state: history.location.state,
    });
    const list = here();
    history.push("/projects/p/cases/c1");
    const opened = here();
    noteArrival(list, opened);
    // The next case takes the entry's place, as moving through the list from a case does.
    history.replace("/projects/p/cases/c2");
    noteArrival(opened, here());
    expect(stepsToList(history.location.state)).toBe(-1);
    uninstall();
  });
});
