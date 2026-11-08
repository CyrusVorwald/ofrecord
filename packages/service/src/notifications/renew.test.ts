import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asSystem, systemPermissions } from "../permissions.ts";
import { recorded } from "../registry/context.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { renewExpiringLink } from "./renew.ts";
import { unsubscribe, unsubscribeHeaders } from "./unsubscribe.ts";

const DAY = 86_400_000;

/**
 * A new link before an emailed link stops (wave 7, ET-8), and one-click unsubscribe (ET-7).
 */
describe.skipIf(!hasDatabase())("a link's renewal and hearing less", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
  });

  const renewals = (caseId: string) =>
    h.sql("system", (tx) =>
      rows<{ actor_id: string; sent_at: Date | null; detail: Record<string, unknown> }>(
        tx,
        sql`SELECT actor_id, sent_at, detail FROM notifications
             WHERE case_id = ${caseId} AND kind = 'resent' AND detail ? 'renewed'`,
      ),
    );

  it("sends a new link three days before one stops while its ask is open, once, unless a newer one went (ET-8)", async () => {
    const started = h.clock.now();
    const c = await h.submittedPurchase({ vendor: "Renewed" });
    await h.drain();
    // Past the deadline, the overdue notices go, each with a fresh link, so the first links' renewals
    // find a newer link and send nothing.
    h.clock.set(new Date(started.getTime() + 4 * DAY));
    await h.drain();
    await h.drain();
    // The newest links are the ones that would stop.
    const newest = async () =>
      (
        await h.sql("system", (tx) =>
          rows<{ expires_at: Date }>(
            tx,
            sql`SELECT l.expires_at FROM magic_links l JOIN assignments a ON a.id = l.assignment_id
                 WHERE a.case_id = ${c.id} ORDER BY l.created_at DESC LIMIT 1`,
          ),
        )
      )[0]?.expires_at as Date;
    const stops = await newest();
    h.clock.set(new Date(stops.getTime() - 4 * DAY));
    await h.drain();
    expect(await renewals(c.id)).toEqual([]);
    h.clock.set(new Date(stops.getTime() - 3 * DAY + 3_600_000));
    await h.drain();
    await h.drain();
    const renewed = await renewals(c.id);
    // Whatever a reminder already renewed, no open ask is left with only a link about to stop.
    const stopping = await h.sql("system", (tx) =>
      rows<{ assignment_id: string }>(
        tx,
        sql`SELECT a.id AS assignment_id FROM assignments a WHERE a.case_id = ${c.id} AND a.status = 'open'
             AND EXISTS (SELECT 1 FROM magic_links l WHERE l.assignment_id = a.id)
             AND NOT EXISTS (SELECT 1 FROM magic_links l WHERE l.assignment_id = a.id AND l.expires_at > ${new Date(h.clock.now().getTime() + 3 * DAY)})`,
      ),
    );
    expect(stopping).toEqual([]);
    expect(renewed.length).toBeGreaterThan(0);
    expect(renewed.every((n) => n.sent_at !== null)).toBe(true);
    await h.drain();
    expect(await renewals(c.id)).toHaveLength(renewed.length);
    h.clock.set(started);
  });

  /** Stages a row no operation writes, as the owner, past `table`'s guards and row security. */
  const staged_ = (table: string, query: ReturnType<typeof sql>) =>
    h.db.transaction(async (tx) => {
      await tx.execute(sql.raw(`ALTER TABLE "${table}" DISABLE TRIGGER USER`));
      await tx.execute(sql.raw(`ALTER TABLE "${table}" NO FORCE ROW LEVEL SECURITY`));
      await tx.execute(query);
      await tx.execute(sql.raw(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`));
      await tx.execute(sql.raw(`ALTER TABLE "${table}" ENABLE TRIGGER USER`));
    });

  /**
   * One case's reviewer link for Budget review, read as its renewal job would run three days before
   * it stops (review S8), the job run directly, so no other job changes what it reads.
   */
  const staged = async () => {
    const c = await h.submittedPurchase({ vendor: "Renew skips" });
    await h.drain();
    const [link] = await h.sql("system", (tx) =>
      rows<{ id: string; assignment_id: string; expires_at: Date; token_hash: string }>(
        tx,
        sql`SELECT l.id, l.assignment_id, l.expires_at, l.token_hash FROM magic_links l
              JOIN assignments a ON a.id = l.assignment_id JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${c.id} AND cr.requirement_id = 'budget' AND l.actor_id = ${h.people.reviewer.id}
             ORDER BY l.created_at DESC LIMIT 1`,
      ),
    );
    if (!link) throw new Error("No reviewer link for Budget review.");
    const renew = async () => {
      h.clock.set(new Date(link.expires_at.getTime() - 3 * DAY + 3_600_000));
      // As the System, as the worker runs it: a notice is read by its recipient and the System alone.
      await h.inContext("admin", (ctx) =>
        asSystem(ctx.tx, ctx.session, (tx, system) =>
          (renewExpiringLink.handler as NonNullable<typeof renewExpiringLink.handler>)(
            {
              ...ctx,
              tx,
              actor: { id: system.id, kind: "system", displayName: system.displayName },
              permissions: recorded(systemPermissions(), system.id),
              channel: "system",
            },
            { payload: { magic_link_id: link.id } } as never,
            undefined as never,
          ),
        ),
      );
      return renewals(c.id);
    };
    return { c, link, renew };
  };

  it("renews an unused link of an open ask when nothing reached its person in three days", async () => {
    const started = h.clock.now();
    const { renew } = await staged();
    expect(await renew()).toHaveLength(1);
    h.clock.set(started);
  });

  it("does not renew a link already used", async () => {
    const started = h.clock.now();
    const { link, renew } = await staged();
    await staged_("magic_links", sql`UPDATE magic_links SET used_at = now() WHERE id = ${link.id}`);
    expect(await renew()).toEqual([]);
    h.clock.set(started);
  });

  it("does not renew the link of an ask that closed", async () => {
    const started = h.clock.now();
    const { c, renew } = await staged();
    await h.decide("reviewer", c.id, "budget", "Approve");
    expect(await renew()).toEqual([]);
    h.clock.set(started);
  });

  it("does not renew a link once its case ended", async () => {
    const started = h.clock.now();
    const { c, renew } = await staged();
    await h.run("close-case", "admin", {
      project_id: h.organization.projectId,
      case_id: c.id,
      reason: "Withdrawn",
    });
    expect(await renew()).toEqual([]);
    h.clock.set(started);
  });

  it("does not renew when a notice of the ask reached its person in the last three days", async () => {
    const started = h.clock.now();
    const { link, renew } = await staged();
    const recent = new Date(link.expires_at.getTime() - 4 * DAY);
    await staged_(
      "notifications",
      sql`UPDATE notifications SET sent_at = ${recent} WHERE assignment_id = ${link.assignment_id}
            AND actor_id = ${h.people.reviewer.id}`,
    );
    expect(await renew()).toEqual([]);
    h.clock.set(started);
  });

  it("does not renew when a newer link went to the same person for the ask", async () => {
    const started = h.clock.now();
    const { link, renew } = await staged();
    await staged_(
      "magic_links",
      sql`INSERT INTO magic_links (id, organization_id, project_id, token_hash, actor_id, assignment_id, expires_at, created_at, created_by_actor_id)
          SELECT gen_random_uuid(), organization_id, project_id, encode(sha256(convert_to(token_hash || '-newer', 'UTF8')), 'hex'), actor_id, assignment_id,
                 expires_at + interval '1 day', created_at + interval '1 second', created_by_actor_id
            FROM magic_links WHERE id = ${link.id}`,
    );
    expect(await renew()).toEqual([]);
    h.clock.set(started);
  });

  it("turns off only what the sealed link names, for its own person, and refuses a forged one (ET-7)", async () => {
    const deps = { ports: h.deps.ports, publicUrl: h.deps.publicUrl, db: h.deps.db };
    const to = {
      organizationId: h.organization.organizationId,
      actorId: h.people.approver.id,
    };
    expect(await unsubscribeHeaders(deps, { ...to, kind: "assigned" })).toEqual({});
    const headers = await unsubscribeHeaders(deps, { ...to, kind: "mentioned" });
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const token = /\/email\/unsubscribe\/([\w-]+)>$/.exec(headers["List-Unsubscribe"] ?? "")?.[1];
    expect(token).toBeTruthy();
    const t = token as string;
    const forged = `${t.slice(0, 10)}${t[10] === "A" ? "B" : "A"}${t.slice(11)}`;
    expect(await unsubscribe(deps, forged, h.clock.now())).toBe(false);
    expect(await unsubscribe(deps, token as string, h.clock.now())).toBe(true);
    const modes = await h.sql("system", (tx) =>
      rows<{ kind: string; mode: string }>(
        tx,
        sql`SELECT kind, mode FROM notification_preferences WHERE actor_id = ${to.actorId} ORDER BY kind`,
      ),
    );
    expect(modes).toEqual([{ kind: "mentioned", mode: "off" }]);
    // The summary's turns off every kind it gathers for them, by default replies and a raised
    // check ceiling, and leaves a kind they chose at once alone (review S8).
    await h.run("update-notification-preferences", "approver", { modes: { decided: "immediate" } });
    const summary = await unsubscribeHeaders(deps, { ...to, kind: "digest" });
    const all = /\/email\/unsubscribe\/([\w-]+)>$/.exec(summary["List-Unsubscribe"] ?? "")?.[1];
    expect(await unsubscribe(deps, all as string, h.clock.now())).toBe(true);
    const after = await h.sql("system", (tx) =>
      rows<{ kind: string; mode: string }>(
        tx,
        sql`SELECT kind, mode FROM notification_preferences WHERE actor_id = ${to.actorId} ORDER BY kind`,
      ),
    );
    expect(after).toEqual([
      { kind: "checks_ceiling_raised", mode: "off" },
      { kind: "decided", mode: "immediate" },
      { kind: "mentioned", mode: "off" },
      { kind: "replied", mode: "off" },
    ]);
  });
});
