import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Worker } from "../jobs/worker.ts";
import { rows } from "../session/index.ts";
import { createHarness, DRAIN_PASSES, type Harness, hasDatabase, untilWaiting } from "./harness.ts";

/** The harness's own promises: what `drain` and the coverage gate rest on. */
describe.skipIf(!hasDatabase())("the test harness", () => {
  let h: Harness;
  /** What this harness recorded for the coverage gate, its own and no other file's. */
  const recorded: string[] = [];

  beforeAll(async () => {
    h = await createHarness({ record: (line) => recorded.push(line) });
  });

  afterAll(async () => {
    await h?.close();
  });

  it("fails a drain whose jobs are still due after its passes, naming them, rather than stop quietly", async () => {
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id) VALUES (gen_random_uuid(), ${h.organization.organizationId}, 'kind-no-worker-runs', '{}', ${h.clock.now()}, ${h.people.admin.id})`,
      ),
    );
    const endless = { runOnce: async () => 1 } as unknown as Worker;
    await expect(h.drain(endless)).rejects.toThrow(
      /^Jobs were still due when the drain stopped, after \d+ passes: .*kind-no-worker-runs \(1\)/,
    );
  });

  it("ends a drain still running when its harness closes, naming what is still due", async () => {
    const other = await createHarness();
    await other.sql("admin", (tx) =>
      tx.execute(
        sql`INSERT INTO jobs (id, organization_id, kind, payload, run_at, created_by_actor_id) VALUES (gen_random_uuid(), ${other.organization.organizationId}, 'kind-left-at-close', '{}', ${other.clock.now()}, ${other.people.admin.id})`,
      ),
    );
    let calls = 0;
    const slow = {
      runOnce: async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return 1;
      },
    } as unknown as Worker;
    const drained = expect(other.drain(slow)).rejects.toThrow(
      /^The harness closed while a drain ran; still due: .*kind-left-at-close \(1\)/,
    );
    while (calls < 3) await new Promise((resolve) => setTimeout(resolve, 10));
    await other.close();
    await drained;
    expect(calls).toBeLessThan(DRAIN_PASSES);
  });

  it("ends a drain whose fan-out is exactly as deep as its passes", async () => {
    let left = DRAIN_PASSES;
    const deep = { runOnce: async () => (left-- > 0 ? 1 : 0) } as unknown as Worker;
    await expect(h.drain(deep)).resolves.toBe(DRAIN_PASSES);
  });

  it("does not count its own setup toward the coverage gate, only a test's calls", async () => {
    const granted = () => recorded.filter((l) => l.startsWith("grant-role:")).length;
    await h.grantRole("reviewer", "Requester");
    expect(granted()).toBe(0);
    const [role] = await h.sql("admin", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM roles WHERE name = 'Viewer'`),
    );
    await h.run("grant-role", "admin", {
      member_id: h.people.reviewer.memberId,
      role_id: role?.id,
      project_id: h.organization.projectId,
    });
    expect(granted()).toBe(1);
  });

  it("stops polling once the work it waits beside ends, before it answers, so no poll runs into the next test", async () => {
    const polls = vi.spyOn(h.db, "execute");
    try {
      await expect(untilWaiting(h, sql`false`, 1, Promise.resolve())).resolves.toBe(false);
      const answered = polls.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(polls.mock.calls.length).toBe(answered);
    } finally {
      polls.mockRestore();
    }
  });
});
