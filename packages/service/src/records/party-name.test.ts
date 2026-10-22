import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";

/** A Party is named (wave 7, OR-9; docs/data-model.md, Party): its built-in Name is required. */
describe.skipIf(!hasDatabase())("a Party's name", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it("is required when a Party is made, at its field", async () => {
    const refused = await failure(
      h.run("create-record", "admin", {
        object_id: h.organization.partyObjectId,
        values: { email: ["someone@example.com"] },
      }),
    );
    expect(refused.code).toBe("invalid");
    expect(refused.details.issues).toEqual([
      expect.objectContaining({ path: ["values", "name"] }),
    ]);
  });

  it("names the Party once given", async () => {
    const made = await h.run<{ title: string | null }>("create-record", "admin", {
      object_id: h.organization.partyObjectId,
      values: { name: "Ferncliff Housing Alliance" },
    });
    expect(made.title).toBe("Ferncliff Housing Alliance");
  });
});
