import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rows, type Tx } from "./index.ts";

/** A transaction whose one query answers `at` as Postgres text, typed by `dataTypeID`. */
const answering = (values: string[], dataTypeID = 1184) =>
  ({
    execute: async () => ({
      rows: values.map((at) => ({ at, note: at })),
      fields: [
        { name: "at", dataTypeID },
        { name: "note", dataTypeID: 25 },
      ],
    }),
  }) as unknown as Tx;

describe("rows", () => {
  it("reads a timestamptz column as the instant it names", async () => {
    const read = await rows<{ at: Date; note: string }>(
      answering([
        "2026-06-01 09:00:00+00",
        "2026-06-01 09:00:00.5+00",
        "2026-06-01 09:00:00.123456+00",
        "2026-06-01 09:00:00+05:30",
      ]),
      sql`SELECT`,
    );
    expect(read.map((r) => r.at.toISOString())).toEqual([
      "2026-06-01T09:00:00.000Z",
      "2026-06-01T09:00:00.500Z",
      "2026-06-01T09:00:00.123Z",
      "2026-06-01T03:30:00.000Z",
    ]);
    expect(read[0]?.note).toBe("2026-06-01 09:00:00+00");
  });

  it("leaves a column that is not a timestamptz as the text Postgres sent", async () => {
    const [read] = await rows(answering(["2026-06-01 09:00:00"], 1114), sql`SELECT`);
    expect(read?.at).toBe("2026-06-01 09:00:00");
  });
});
