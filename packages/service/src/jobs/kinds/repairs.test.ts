import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../../testing/harness.ts";
import { createWorker } from "../worker.ts";
import { rebuildProjections, reprojectOpenCases } from "./rebuild-projections.ts";

/**
 * A role change repairs the open Cases it reaches in the background: a burst of changes queues one
 * repair per Case while it waits, never one per change, and the work a person waits on (a document
 * check, a notice) is claimed before it.
 */
describe.skipIf(!hasDatabase())("repairs after role changes", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  it("queue one repair per open case for a burst of grants, behind the work a person waits on", async () => {
    await h.purchaseToApproval();
    await h.purchaseToApproval();
    await h.drain();
    // Only the fan-out runs, so the repairs it queues wait as they would behind a busy worker.
    const fanOut = createWorker({
      ...h.deps,
      kinds: { [reprojectOpenCases.name]: reprojectOpenCases },
      organizations: [h.organization.organizationId],
    });
    const [viewer] = await h.sql("admin", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM roles WHERE name = 'Approver'`),
    );
    for (let i = 0; i < 3; i++) {
      const grant = await h.run<{ id: string }>("grant-role", "admin", {
        member_id: h.people.requester.memberId,
        role_id: viewer?.id,
        project_id: h.organization.projectId,
      });
      await h.run("revoke-role", "admin", { role_grant_id: grant.id });
      await fanOut.runOnce();
    }
    const waiting = await h.sql("admin", (tx) =>
      rows<{ case_id: string; n: number; priority: number }>(
        tx,
        sql`SELECT payload->>'case_id' AS case_id, count(*)::int AS n, min(priority)::int AS priority
              FROM jobs WHERE kind = ${rebuildProjections.name} AND completed_at IS NULL
             GROUP BY 1`,
      ),
    );
    expect(waiting.length).toBeGreaterThanOrEqual(2);
    expect(waiting.filter((w) => w.n > 1)).toEqual([]);
    expect(waiting.every((w) => w.priority > 0)).toBe(true);
    await h.drain();
  });
});
