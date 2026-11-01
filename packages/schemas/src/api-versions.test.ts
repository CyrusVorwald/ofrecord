import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  apiVersions,
  ENUM_SINCE_KEY,
  enumSince,
  FIRST_API_VERSION,
  type LaterApiVersion,
  newestApiVersion,
  resolveApiVersion,
  SINCE_KEY,
  since,
} from "./api-versions.ts";
import { contracts } from "./contracts/index.ts";
import { sinceOf } from "./registry.ts";

const known = { served: ["2026-10-11", "2027-03-31"], retired: ["2025-09-30"] };

describe("resolveApiVersion", () => {
  it("serves the API version named, else the pin, else the newest", () => {
    expect(resolveApiVersion({ requested: "2026-10-11" }, known)).toEqual({
      ok: true,
      version: "2026-10-11",
    });
    expect(resolveApiVersion({ pinned: "2026-10-11" }, known)).toMatchObject({
      version: "2026-10-11",
    });
    expect(
      resolveApiVersion({ requested: "2027-03-31", pinned: "2026-10-11" }, known),
    ).toMatchObject({ version: "2027-03-31" });
    expect(resolveApiVersion({}, known)).toMatchObject({ version: "2027-03-31" });
    expect(resolveApiVersion({})).toEqual({ ok: true, version: newestApiVersion });
  });

  it("refuses an API version it does not serve, never moving the request to another", () => {
    expect(resolveApiVersion({ requested: "2028-01-01" }, known)).toEqual({
      ok: false,
      status: 400,
      code: "unsupported_api_version",
      message:
        "API version 2028-01-01 is newer than this deployment. This deployment serves API versions 2026-10-11 to 2027-03-31.",
    });
    expect(resolveApiVersion({ requested: "2026-12-01" }, known)).toMatchObject({
      status: 400,
      message:
        "2026-12-01 is not an API version. This deployment serves API versions 2026-10-11 to 2027-03-31.",
    });
    // A header sent empty names nothing, so it is refused rather than read as absent.
    expect(resolveApiVersion({ requested: " ", pinned: "2026-10-11" }, known)).toEqual({
      ok: false,
      status: 400,
      code: "unsupported_api_version",
      message:
        "The OfRecord-Api-Version header is empty. This deployment serves API versions 2026-10-11 to 2027-03-31.",
    });
    expect(resolveApiVersion({ pinned: "2025-09-30" }, known)).toEqual({
      ok: false,
      status: 410,
      code: "api_version_retired",
      message:
        "API version 2025-09-30 is no longer served. This deployment serves API versions 2026-10-11 to 2027-03-31.",
    });
  });
});

describe("since", () => {
  const served = apiVersions.map((v) => v.version as string);

  it("marks a field and an enum value with the API version it arrived in", () => {
    // While one API version is served no mark is well typed, so a later one is cast here.
    const later = "2027-03-31" as LaterApiVersion;
    expect(z.globalRegistry.get(since(z.string(), later))).toMatchObject({ [SINCE_KEY]: later });
    expect(z.globalRegistry.get(enumSince(z.enum(["a", "b"]), { b: later }))).toMatchObject({
      [ENUM_SINCE_KEY]: { b: later },
    });
    // A value the enum does not hold is no value to mark.
    // @ts-expect-error: "c" is not one of the enum's values.
    enumSince(z.enum(["a", "b"]), { c: later });
  });

  it("never marks anything with the first API version, which every unmarked field arrived in", () => {
    // @ts-expect-error: a field of the first API version carries no mark (schemas A-18).
    since(z.string(), FIRST_API_VERSION);
    // @ts-expect-error: nor does an enum value of it.
    enumSince(z.enum(["a", "b"]), { b: FIRST_API_VERSION });
    // A second API version is a mark's to name: only the first is left out.
    expectTypeOf<
      Exclude<"2026-10-11" | "2027-03-31", typeof FIRST_API_VERSION>
    >().toEqualTypeOf<"2027-03-31">();
  });

  it("names a served API version on every operation, field, and enum value that names one", () => {
    const marks: string[] = [];
    for (const c of contracts) {
      marks.push(sinceOf(c));
      for (const schema of [c.input, c.output]) {
        JSON.stringify(z.toJSONSchema(schema, { unrepresentable: "any", io: "input" }), (k, v) => {
          if (k === SINCE_KEY) marks.push(v);
          if (k === ENUM_SINCE_KEY) marks.push(...Object.values(v as Record<string, string>));
          return v;
        });
      }
    }
    expect(marks.filter((m) => !served.includes(m))).toEqual([]);
    expect(FIRST_API_VERSION).toBe(served[0]);
  });
});
