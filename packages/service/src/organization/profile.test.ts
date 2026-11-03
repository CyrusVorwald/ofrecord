import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";

/** A person's own profile (wave 7, SA-13): their name, and their sessions elsewhere. */
describe.skipIf(!hasDatabase())("profile", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("update-my-profile renames the caller alone, recorded with the name before and after", async () => {
    const before = h.people.requester.displayName;
    const answered = await h.run<{ display_name: string }>("update-my-profile", "requester", {
      display_name: "  Riley Q. Requester ",
    });
    expect(answered).toEqual({ display_name: "Riley Q. Requester" });
    const names = await h.sql("requester", (tx) =>
      rows<{ id: string; display_name: string }>(
        tx,
        sql`SELECT id, display_name FROM actors WHERE id IN (${h.people.requester.id}, ${h.people.admin.id})`,
      ),
    );
    expect(names.find((n) => n.id === h.people.requester.id)?.display_name).toBe(
      "Riley Q. Requester",
    );
    expect(names.find((n) => n.id === h.people.admin.id)?.display_name).toBe(
      h.people.admin.displayName,
    );
    expect(await h.auditDetails("profile.renamed", h.people.requester.memberId)).toEqual([
      { from: before, to: "Riley Q. Requester" },
    ]);
    await fails(h.run("update-my-profile", "requester", { display_name: "" }), "invalid");
  });

  it("end-other-sessions ends every other live session of the caller's and keeps the one it came through", async () => {
    const at = h.clock.now();
    const later = new Date(at.getTime() + 60 * 60 * 1000);
    const session = async (actorId: string) => {
      const id = uuidv7();
      await h.sql("system", (tx) =>
        tx.execute(
          sql`INSERT INTO sessions (id, organization_id, actor_id, token_hash, last_seen_at, expires_at, created_by_actor_id)
              VALUES (${id}, ${h.organization.organizationId}, ${actorId}, encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), now(), ${later}, ${actorId})`,
        ),
      );
      return id;
    };
    const here = await session(h.people.reviewer.id);
    const phone = await session(h.people.reviewer.id);
    const laptop = await session(h.people.reviewer.id);
    const someoneElse = await session(h.people.approver.id);
    const answered = await h.run<{ ended: number }>(
      "end-other-sessions",
      "reviewer",
      {},
      { sessionId: here },
    );
    expect(answered).toEqual({ ended: 2 });
    const revoked = await h.sql("system", (tx) =>
      rows<{ id: string; revoked: boolean }>(
        tx,
        sql`SELECT id, revoked_at IS NOT NULL AS revoked FROM sessions
             WHERE id IN (${here}, ${phone}, ${laptop}, ${someoneElse})`,
      ),
    );
    expect(Object.fromEntries(revoked.map((r) => [r.id, r.revoked]))).toEqual({
      [here]: false,
      [phone]: true,
      [laptop]: true,
      [someoneElse]: false,
    });
    expect(await h.auditDetails("sessions.ended", h.people.reviewer.id)).toEqual([{ ended: 2 }]);
    // Again, nothing is left to end, and nothing more is recorded.
    expect(await h.run("end-other-sessions", "reviewer", {}, { sessionId: here })).toEqual({
      ended: 0,
    });
    expect(await h.auditDetails("sessions.ended", h.people.reviewer.id)).toHaveLength(1);
  });
});
