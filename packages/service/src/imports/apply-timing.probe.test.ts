import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("apply timing probe", () => {
  let h: Harness;
  let objectId: string;
  beforeAll(async () => {
    h = await createHarness();
    objectId = (
      await h.run<{ id: string }>("create-object", "admin", {
        project_id: h.organization.projectId,
        name: "Seat",
        plural_name: "Seats",
        slug: "seat",
      })
    ).id;
    for (const [i, slug] of ["name", "a", "b", "c", "d", "e"].entries())
      await h.run("create-attribute", "admin", {
        object_id: objectId,
        name: slug.toUpperCase() + i,
        slug,
        type: "text",
      });
  });
  afterAll(() => h?.close());
  for (const rows of [250, 1000, 2000]) {
    it(`applies ${rows} rows`, async () => {
      const lines = Array.from(
        { length: rows },
        (_, i) => `Seat ${rows}-${i},a${i},b${i},c${i},d${i},e${i}`,
      );
      const job = await h.run<{ id: string; counts: Record<string, number>; plan_version: number }>(
        "create-import",
        "admin",
        {
          object_id: objectId,
          file_name: "s.csv",
          text: ["A0,A1,B2,C3,D4,E5".replace("A0", "Name"), ...lines].join("\n"),
        },
      );
      const began = performance.now();
      await h.run("apply-import", "admin", {
        import_id: job.id,
        expected: job.counts,
        plan_version: job.plan_version,
      });
      console.info(
        `apply probe: ${rows} rows x 6 columns in ${Math.round(performance.now() - began)} ms`,
      );
      expect(job.counts.create).toBe(rows);
    }, 600_000);
  }
});
