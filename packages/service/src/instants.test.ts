import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "./errors.ts";
import { createHarness, type Harness, hasDatabase } from "./testing/harness.ts";

/**
 * An instant's offset reaches Postgres as it came, so one Postgres cannot hold (past fifteen hours
 * and fifty-nine minutes, "time zone displacement out of range") must be refused as invalid input,
 * never answered as an internal error. Each operation here binds the string it was given.
 */
const FAR_OFFSET = "2026-10-01T03:42:00-21:00";

/** Resolves to "ok", or the code of a service error; rejects with anything else, which a 500 is. */
const outcome = (run: Promise<unknown>) =>
  run.then(
    () => "ok",
    (e: unknown) => {
      if (isServiceError(e)) return e.code;
      throw e;
    },
  );

describe.skipIf(!hasDatabase())("an instant with an offset past fifteen hours", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  it("is refused by mark-case-read", async () => {
    const c = await h.purchaseToApproval();
    const read = h.run("mark-case-read", "approver", {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      read_through: FAR_OFFSET,
    });
    await expect(outcome(read)).resolves.toBe("invalid");
  });

  it("is refused by save-unsent-text", async () => {
    const c = await h.purchaseToApproval();
    const saved = h.run("save-unsent-text", "approver", {
      place: "comment",
      case_id: c.case.id,
      body: "half a thought",
      client_at: FAR_OFFSET,
    });
    await expect(outcome(saved)).resolves.toBe("invalid");
  });

  it("is refused by update-view", async () => {
    const view = await h.run<{ id: string }>("create-view", "approver", {
      project_id: h.organization.projectId,
      name: "Mine",
      is_shared: false,
      definition: { sort: "created", direction: "desc", group: "none", filters: {} },
    });
    const updated = h.run("update-view", "approver", {
      project_id: h.organization.projectId,
      view_id: view.id,
      expected_updated_at: FAR_OFFSET,
    });
    await expect(outcome(updated)).resolves.toBe("invalid");
  });

  it("is read at the edge Postgres holds", async () => {
    const c = await h.purchaseToApproval();
    const read = h.run("mark-case-read", "approver", {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      read_through: "2026-10-01T03:42:00-15:59",
    });
    await expect(outcome(read)).resolves.toBe("ok");
  });
});
