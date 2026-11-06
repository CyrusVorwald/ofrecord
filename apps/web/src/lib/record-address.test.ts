import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";
import type { QueryFilter } from "@ofrecord/schemas/query";
import { describe, expect, it } from "vitest";
import { addressOf, shownFilter, validateObjectSearch } from "./record-address";

const urgent: QueryFilter = {
  field: "attribute:0190a000-0000-7000-8000-000000000001",
  op: "is",
  value: true,
};
const view = "0190a000-0000-7000-8000-0000000000aa";

describe("a records list's address (records-lists E-8)", () => {
  it("reads the View, the search, and a filter, and leaves out what it cannot read", () => {
    expect(validateObjectSearch({ view, q: "jun", filter: urgent })).toEqual({
      view,
      q: "jun",
      filter: urgent,
    });
    expect(validateObjectSearch({ view: "nope", q: " ", filter: { nope: 1 } })).toEqual({});
  });

  it("keeps a search of at most the search limit and drops a longer one", () => {
    const longest = "q".repeat(SEARCH_QUERY_MAX);
    expect(validateObjectSearch({ q: longest })).toEqual({ q: longest });
    expect(validateObjectSearch({ q: `${longest}q` })).toEqual({});
  });

  it("trims an object page's search as Search's is", () => {
    expect(validateObjectSearch({ q: " jun " })).toEqual({ q: "jun" });
  });

  it("shows the address's filter, else the View's own, and none for an empty group", () => {
    expect(shownFilter(undefined, urgent)).toBe(urgent);
    expect(shownFilter(urgent, undefined)).toBe(urgent);
    expect(shownFilter({ and: [] }, urgent)).toBeUndefined();
  });

  it("keeps a View's link bare while it shows its own filter, and says what differs", () => {
    expect(addressOf({ q: "jun" }, { viewId: view, filter: urgent }, urgent)).toEqual({
      view,
      q: "jun",
    });
    expect(addressOf({}, { viewId: null, filter: urgent }, undefined)).toEqual({ filter: urgent });
    // Cleared over a View that filters: an empty group, so the View's own does not come back.
    expect(addressOf({}, { viewId: view, filter: undefined }, urgent)).toEqual({
      view,
      filter: { and: [] },
    });
  });

  it("keeps a View's link bare while it shows its own filter with its keys in another order", () => {
    const reordered: QueryFilter = { value: true, op: "is", field: urgent.field };
    expect(addressOf({}, { viewId: view, filter: reordered }, urgent)).toEqual({ view });
  });
});
