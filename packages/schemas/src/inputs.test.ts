import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  answeredDay,
  answeredInstant,
  clientId,
  fieldSets,
  instant,
  isoDate,
  named,
  oneFieldSet,
  optionalInstant,
  queryBoolean,
  rowId,
  slug,
} from "./inputs.ts";
import { isInstantText } from "./wall-time.ts";

describe("a date and an instant", () => {
  it("is a day the calendar has", () => {
    expect(isoDate.safeParse("2028-02-29").success).toBe(true);
    expect(isoDate.safeParse("2026-02-30").error?.issues[0]?.message).toBe("Enter a date.");
    expect(instant.safeParse("2028-02-29T09:00:00Z").success).toBe(true);
    expect(instant.safeParse("2026-02-30T09:00:00Z").success).toBe(false);
    expect(instant.safeParse("2026-04-31T09:00:00+02:00").success).toBe(false);
  });

  // Postgres refuses an offset past 15:59 and the year 0, which RFC 3339 and zod allow.
  it.each([
    ["2026-10-01T03:42:00-15:59", true],
    ["2026-10-01T03:42:00+14:00", true],
    ["2026-10-01T03:42:00-16:00", false],
    ["2026-10-01T03:42:00+23:59", false],
    ["0001-01-01T00:00:00Z", true],
    ["0000-01-01T00:00:00Z", false],
    ["9999-12-31T23:59:59.999Z", true],
  ])("%s is an instant Postgres holds: %s", (value, ok) => {
    expect(instant.safeParse(value).success).toBe(ok);
    expect(optionalInstant.safeParse(value).success).toBe(ok);
  });

  it("says why an instant Postgres cannot hold is refused", () => {
    expect(instant.safeParse("2026-10-01T03:42:00-21:00").error?.issues[0]?.message).toBe(
      "Enter a time zone offset of at most 15:59 from UTC.",
    );
    expect(isoDate.safeParse("0000-01-01").error?.issues[0]?.message).toBe(
      "Enter a date from year 1.",
    );
    expect(isoDate.safeParse("0001-01-01").success).toBe(true);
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

  it("is at most 100 characters", () => {
    expect(slug.safeParse(`a${"b".repeat(99)}`).success).toBe(true);
    expect(slug.safeParse(`a${"b".repeat(100)}`).error?.issues[0]?.message).toBe(
      "A slug is at most 100 characters.",
    );
  });

  it("says what a slug is", () => {
    expect(slug.safeParse("Budget").error?.issues[0]?.message).toBe(
      "A slug is lowercase letters, digits, dashes, and underscores, and starts with a letter.",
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

  it("is one line with no control characters, and asked for when missing", () => {
    for (const value of ["a\u0000b", "a\nb", "a\tb", "a\u0007b"]) {
      expect(
        named()
          .safeParse(value)
          .error?.issues.map((i) => i.message),
      ).toEqual(["A name cannot hold tabs or line breaks."]);
    }
    expect(named("plural name").safeParse("a\nb").error?.issues[0]?.message).toBe(
      "A plural name cannot hold tabs or line breaks.",
    );
    expect(named().safeParse(undefined).error?.issues[0]?.message).toBe("Enter a name.");
    expect(named("title").safeParse(5).error?.issues[0]?.message).toBe("Enter a title.");
  });

  it("takes a longer limit where one is given", () => {
    expect(named("name", 255).safeParse("n".repeat(255)).success).toBe(true);
    expect(named("name", 255).safeParse("n".repeat(256)).error?.issues[0]?.message).toBe(
      "A name is at most 255 characters.",
    );
  });
});

describe("a boolean in a query string", () => {
  it("is true or false, as written", () => {
    expect(queryBoolean.parse("true")).toBe(true);
    expect(queryBoolean.parse("false")).toBe(false);
    expect(queryBoolean.parse(true)).toBe(true);
    expect(queryBoolean.parse(false)).toBe(false);
    for (const wrong of ["1", "0", "TRUE", "yes", "on", ""]) {
      expect(queryBoolean.safeParse(wrong).success, wrong).toBe(false);
    }
  });
});

describe("an id", () => {
  const v7 = "0190f5a4-7c1e-7d3a-9b2f-1a2b3c4d5e6f";

  it("says in plain words when it is not an id, and reads one in lower case", () => {
    for (const value of ["not-an-id", undefined, null]) {
      expect(rowId.safeParse(value).error?.issues[0]?.message).toBe("That is not an id.");
    }
    expect(rowId.parse(v7.toUpperCase())).toBe(v7);
  });

  it("is minted by a client as a lowercase UUIDv7", () => {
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
      expect(clientId.safeParse(wrong).error?.issues[0]?.message).toBe("That is not an id.");
    }
  });

  it("reads an instant as a date", () => {
    expect(optionalInstant.parse("2026-05-01T09:00:00Z")).toEqual(new Date("2026-05-01T09:00:00Z"));
  });
});

// One rule for an instant (schemas B-1): the case query's zod-free check and the contracts' agree.
describe("an instant, as the case query and the contracts read it", () => {
  it.each([
    "2026-01-01T00:00:00Z",
    "2026-01-01T23:59:59.123456789012Z",
    "2026-01-01T12:00:00+15:59",
    "2026-01-01T12:00:00-05:00",
    "2028-02-29T00:00:00Z",
    "2026-02-31T00:00:00Z",
    "0000-01-01T00:00:00Z",
    "2026-01-01T00:00:00+23:00",
    "2026-01-01T00:00:00+16:00",
    "2026-01-01T24:00:00Z",
    "2026-01-01T23:59:60Z",
    "2026-01-01T00:00Z",
    "2026-01-01T00:60:00Z",
    "2026-01-01 00:00:00Z",
    "2026-01-01T00:00:00",
    "2026-01-01t00:00:00z",
  ])("%s", (value) => {
    expect(isInstantText(value)).toBe(instant.safeParse(value).success);
  });
});

// One rule names exactly one of a contract's field sets, checked where it is recorded (schemas D-1).
describe("oneFieldSet", () => {
  const either = oneFieldSet(
    z.strictObject({ case_id: z.string().optional(), record_id: z.string().optional() }),
    { message: "Name a case or a record." },
    ["case_id"],
    ["record_id"],
  );
  it("takes exactly one set, and refuses none or both with its sentence", () => {
    expect(either.safeParse({ case_id: "c" }).success).toBe(true);
    expect(either.safeParse({ record_id: "r" }).success).toBe(true);
    for (const input of [{}, { case_id: "c", record_id: "r" }])
      expect(either.safeParse(input).error?.issues.map((i) => i.message)).toEqual([
        "Name a case or a record.",
      ]);
  });
  it("compares a set of several fields as a whole, in any order", () => {
    const sets = oneFieldSet(
      z.strictObject({
        a: z.string().optional(),
        b: z.string().optional(),
        c: z.string().optional(),
      }),
      { message: "Send a and b, or c." },
      ["a", "b"],
      ["c"],
    );
    expect(sets.safeParse({ b: "2", a: "1" }).success).toBe(true);
    expect(sets.safeParse({ c: "3" }).success).toBe(true);
    for (const input of [{ a: "1" }, { a: "1", c: "3" }])
      expect(sets.safeParse(input).success).toBe(false);
  });
  it("records the sets on the schema it answers, for the document", () => {
    expect(fieldSets.get(either)?.sets).toEqual([["case_id"], ["record_id"]]);
  });
});

// Quality schemas A-17: an answer's instant is RFC 3339 with its offset, as a Date and a timestamptz
// inside JSON are written; Postgres's own text form, which a top-level column read without rows()
// is, fails the output parse.
describe("an answer's instant and day", () => {
  it.each([
    new Date("2026-11-08T12:00:00Z").toISOString(),
    "2026-11-08T12:00:00Z",
    "2026-11-08T12:00:00+00:00",
    "2026-11-08T12:00:00.123456+00:00",
  ])("takes %s", (v) => expect(answeredInstant.safeParse(v).success).toBe(true));

  it.each(["2026-11-08 12:00:00+00", "2026-11-08T12:00:00+00", "2026-11-08T12:00:00", ""])(
    "refuses %j",
    (v) => expect(answeredInstant.safeParse(v).success).toBe(false),
  );

  it("takes a day alone", () => {
    expect(answeredDay.safeParse("2026-11-08").success).toBe(true);
    expect(answeredDay.safeParse("2026-11-08T00:00:00Z").success).toBe(false);
  });
});
