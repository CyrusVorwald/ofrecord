import { SEARCH_QUERY_MAX } from "@ofrecord/schemas/limits";
import { describe, expect, it } from "vitest";
import { optionalString, searchText } from "./search-params";

describe("an optional param of an address", () => {
  it("is read when it is text and left out when empty or not text", () => {
    expect(optionalString({ slack: "connected" }, "slack")).toEqual({ slack: "connected" });
    expect(optionalString({ slack: "" }, "slack")).toEqual({});
    expect(optionalString({ slack: 1 }, "slack")).toEqual({});
    expect(optionalString({}, "slack")).toEqual({});
  });
});

describe("a search in an address", () => {
  it("reads a number as the text it was typed as, so a search for a case number is kept", () => {
    expect(searchText(1042)).toBe("1042");
  });

  it("is trimmed, and dropped when blank or over the search limit", () => {
    expect(searchText("  jun ")).toBe("jun");
    expect(searchText("   ")).toBeUndefined();
    expect(searchText("q".repeat(SEARCH_QUERY_MAX))).toBe("q".repeat(SEARCH_QUERY_MAX));
    expect(searchText("q".repeat(SEARCH_QUERY_MAX + 1))).toBeUndefined();
    expect(searchText({ q: "jun" })).toBeUndefined();
  });
});
