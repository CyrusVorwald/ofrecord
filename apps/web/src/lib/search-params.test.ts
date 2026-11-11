import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";
import { defaultStringifySearch } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { optionalOneOf, optionalString, parseSearch, searchText } from "./search-params";

describe("an optional param of an address", () => {
  it("is read when it is text and left out when empty or not text", () => {
    expect(optionalString({ slack: "connected" }, "slack")).toEqual({ slack: "connected" });
    expect(optionalString({ slack: "" }, "slack")).toEqual({});
    expect(optionalString({ slack: 1 }, "slack")).toEqual({});
    expect(optionalString({}, "slack")).toEqual({});
  });
  it("is read only when it names one of the values asked for", () => {
    const outcomes = ["added", "expired"] as const;
    expect(optionalOneOf({ slack: "expired" }, "slack", outcomes)).toEqual({ slack: "expired" });
    expect(optionalOneOf({ slack: "nonsense" }, "slack", outcomes)).toEqual({});
    // A name every object inherits is no value.
    expect(optionalOneOf({ slack: "toString" }, "slack", outcomes)).toEqual({});
    expect(optionalOneOf({ slack: 1 }, "slack", outcomes)).toEqual({});
  });
});

describe("a search in an address", () => {
  it("reads q as the text written, where the router would read it as JSON", () => {
    expect(parseSearch("?q=1042&page=2")).toEqual({ q: "1042", page: 2 });
    expect(parseSearch("?q=1e3").q).toBe("1e3");
    expect(parseSearch("?q=1.50").q).toBe("1.50");
    expect(parseSearch("?q=12345678901234567890").q).toBe("12345678901234567890");
    expect(parseSearch("?q=null").q).toBe("null");
    expect(parseSearch("?q=true").q).toBe("true");
    expect(parseSearch("?q=jun%20budget").q).toBe("jun budget");
    expect(parseSearch("?type=records")).toEqual({ type: "records" });
  });

  it("reads back each q the router writes as it was given", () => {
    for (const q of ["1042", "1e3", "null", "true", '"quoted"', "jun", '"', "{}"])
      expect(parseSearch(defaultStringifySearch({ q })).q).toBe(q);
  });

  it("is trimmed, and dropped when blank or over the search limit", () => {
    expect(searchText("  jun ")).toBe("jun");
    expect(searchText("   ")).toBeUndefined();
    expect(searchText("q".repeat(SEARCH_QUERY_MAX))).toBe("q".repeat(SEARCH_QUERY_MAX));
    expect(searchText("q".repeat(SEARCH_QUERY_MAX + 1))).toBeUndefined();
    expect(searchText({ q: "jun" })).toBeUndefined();
  });
});
