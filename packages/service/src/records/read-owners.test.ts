import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { attributesOfObject, readRecordValues } from "./values.ts";

// The values of many Records read in one query and handed back to each, in the order asked, from
// values grouped once by Record (eow-b review R2-B1: filtered per Record it was quadratic).
describe.skipIf(!hasDatabase())("the values of many Records read at once", () => {
  let h: Harness;
  let objectId: string;
  const ids: string[] = [];
  beforeAll(async () => {
    h = await createHarness();
    objectId = (
      await h.run<{ id: string }>("create-object", "admin", {
        project_id: h.organization.projectId,
        name: "Locker",
        plural_name: "Lockers",
        slug: "locker",
      })
    ).id;
    for (const slug of ["name", "code"])
      await h.run("create-attribute", "admin", {
        object_id: objectId,
        name: slug === "name" ? "Name" : "Code",
        slug,
        type: "text",
      });
    for (const values of [
      { name: "Locker 1", code: "L-1" },
      { name: "Locker 2" },
      { name: "Locker 3", code: "L-3" },
    ])
      ids.push(
        (await h.run<{ id: string }>("create-record", "admin", { object_id: objectId, values })).id,
      );
  });
  afterAll(() => h?.close());

  it("gives each Record its own values, in the order asked, one with none of some empty", async () => {
    const read = await h.sql("admin", async (tx) => {
      const attributes = await attributesOfObject(tx, objectId);
      return readRecordValues(
        tx,
        [...ids].reverse().map((id) => ({ id, attributes })),
        null,
      );
    });
    expect(read.map((v) => [v.name, v.code])).toEqual([
      ["Locker 3", "L-3"],
      ["Locker 2", null],
      ["Locker 1", "L-1"],
    ]);
  });
});
