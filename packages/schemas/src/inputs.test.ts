import { describe, expect, it } from "vitest";
import { asOf, clientId, isoDate, isRowId, named, slug } from "./inputs.ts";

describe("a date", () => {
  it("is a day the calendar has", () => {
    expect(isoDate.safeParse("2028-02-29").success).toBe(true);
    expect(isoDate.safeParse("2026-02-30").error?.issues[0]?.message).toBe("Enter a date.");
  });
});

describe("a slug", () => {
  it.each([
    ["budget-review_2", true],
    ["b", true],
    ["2026-budget", false],
    ["Budget", false],
    ["budget review", false],
    ["budget!", false],
    ["-budget", false],
  ])("%s is a slug: %s", (value, ok) => {
    expect(slug.safeParse(value).success).toBe(ok);
  });

  it("says what a slug is", () => {
    expect(slug.safeParse("Budget").error?.issues[0]?.message).toBe(
      "A slug is lower-case letters, digits, dashes, and underscores, and starts with a letter.",
    );
  });
});

describe("a name", () => {
  it("is trimmed, not empty, and at most 200 characters, in the field's own word", () => {
    expect(named().parse("  Purchasing ")).toBe("Purchasing");
    expect(named("title").safeParse(" ").error?.issues[0]?.message).toBe("Enter a title.");
    expect(named().safeParse(" ").error?.issues[0]?.message).toBe("Enter a name.");
    expect(named().safeParse("n".repeat(200)).success).toBe(true);
    expect(named().safeParse("n".repeat(201)).error?.issues[0]?.message).toBe(
      "A name is at most 200 characters.",
    );
  });
});

describe("an id", () => {
  const v7 = "0190f5a4-7c1e-7d3a-9b2f-1a2b3c4d5e6f";

  it("is a row's id only when it is a UUID", () => {
    expect(isRowId(v7)).toBe(true);
    expect(isRowId("budget")).toBe(false);
  });

  it("is minted by a client as a lower-case UUIDv7", () => {
    expect(clientId.safeParse(v7).success).toBe(true);
    for (const wrong of [
      v7.toUpperCase(),
      `x${v7}`,
      `${v7}0`,
      v7.replace("-7d3a-", "-4d3a-"),
      v7.replace("-9b", "-cb"),
      v7.replace("0190f5a4", "0190f5a"),
      v7.replace("0190f5a4", "0190g5a4"),
      v7.replace("-7c1e-", "-7c1-"),
      v7.replace("-7c1e-", "-7c1g-"),
      v7.replace("-7d3a-", "-7d3-"),
      v7.replace("-7d3a-", "-7d3g-"),
      v7.replace("-9b2f-", "-9b2-"),
      v7.replace("-9b2f-", "-9b2g-"),
      v7.replace("1a2b3c4d5e6f", "1a2b3c4d5e6"),
      v7.replace("1a2b3c4d5e6f", "1a2b3c4d5e6g"),
    ]) {
      expect(clientId.safeParse(wrong).error?.issues[0]?.message).toBe(
        "must be a UUIDv7 in lower case",
      );
    }
  });

  it("reads an instant as a date", () => {
    expect(asOf.parse("2026-05-01T09:00:00Z")).toEqual(new Date("2026-05-01T09:00:00Z"));
  });
});
