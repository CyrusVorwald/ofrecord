import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { createSession, recordSignInFailure, resolveSession, revokeSession } from "./sessions.ts";

describe.skipIf(!hasDatabase())("sessions", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const signIn = () =>
    h.service.signIn({
      organizationSlug: h.slug,
      claims: { issuer: "https://idp.test", subject: "approver" },
    });

  it("creates a session its token resolves, keeps the ID token encrypted, and audits the sign-in", async () => {
    const signedIn = await signIn();
    const created = await createSession(h.db, h.ports.ports.kms, {
      signedIn,
      idToken: "header.payload.signature",
      channel: "web",
      now: h.clock.now(),
    });
    const resolved = await resolveSession(h.db, created.token, h.clock.now());
    expect(resolved?.actor.id).toBe(h.people.approver.id);
    expect(resolved?.actor.displayName).toBe("Ada Approver");
    expect(resolved?.member.email).toBe("approver@example.com");
    expect(resolved?.session).toEqual(signedIn.session);
    const stored = await h.sql("admin", (tx) =>
      rows<{ token_hash: string; id_token_encrypted: string }>(
        tx,
        sql`SELECT token_hash, id_token_encrypted FROM sessions WHERE id = ${created.id}`,
      ),
    );
    expect(stored[0]?.token_hash).not.toContain(created.token);
    expect(stored[0]?.id_token_encrypted).not.toBe("header.payload.signature");
    const audits = await h.sql("admin", (tx) =>
      rows<{ subject_id: string }>(
        tx,
        sql`SELECT subject_id FROM audit_events WHERE kind = 'sign_in.succeeded' AND actor_id = ${h.people.approver.id}`,
      ),
    );
    expect(audits.map((a) => a.subject_id)).toContain(created.id);
    expect(await resolveSession(h.db, "not-a-token", h.clock.now())).toBeNull();
  });

  it("lasts twelve hours, touches last_seen_at at most every five minutes, and touches it forward only", async () => {
    const signedIn = await signIn();
    const now = h.clock.now();
    const created = await createSession(h.db, h.ports.ports.kms, { signedIn, channel: "web", now });
    expect(created.expiresAt.getTime() - now.getTime()).toBe(12 * 3_600_000);
    const seen = () =>
      h.sql("admin", (tx) =>
        rows<{ last_seen_at: Date }>(
          tx,
          sql`SELECT last_seen_at FROM sessions WHERE id = ${created.id}`,
        ),
      );
    await resolveSession(h.db, created.token, new Date(now.getTime() + 60_000));
    expect((await seen())[0]?.last_seen_at.getTime()).toBe(now.getTime());
    const later = new Date(now.getTime() + 6 * 60_000);
    await resolveSession(h.db, created.token, later);
    expect((await seen())[0]?.last_seen_at.getTime()).toBe(later.getTime());
    // A request that reads an older clock, racing a later one, updates nothing and does not fail.
    await resolveSession(h.db, created.token, new Date(now.getTime() + 5.5 * 60_000));
    expect((await seen())[0]?.last_seen_at.getTime()).toBe(later.getTime());
  });

  it("stops resolving when the session expires, is revoked, or the member is removed", async () => {
    const signedIn = await signIn();
    const short = await createSession(h.db, h.ports.ports.kms, {
      signedIn,
      channel: "web",
      now: h.clock.now(),
      ttlSeconds: 60,
    });
    expect(await resolveSession(h.db, short.token, h.clock.now())).not.toBeNull();
    const later = new Date(h.clock.now().getTime() + 61_000);
    expect(await resolveSession(h.db, short.token, later)).toBeNull();

    const revoked = await createSession(h.db, h.ports.ports.kms, {
      signedIn,
      idToken: "id-token",
      channel: "web",
      now: h.clock.now(),
    });
    const resolved = await resolveSession(h.db, revoked.token, h.clock.now());
    if (!resolved) throw new Error("expected a session");
    const ended = await revokeSession(h.db, h.ports.ports.kms, {
      resolved,
      channel: "web",
      now: h.clock.now(),
    });
    expect(ended.idToken).toBe("id-token");
    expect(await resolveSession(h.db, revoked.token, h.clock.now())).toBeNull();

    const removed = await createSession(h.db, h.ports.ports.kms, {
      signedIn: await h.service.signIn({
        organizationSlug: h.slug,
        claims: { issuer: "https://idp.test", subject: "reviewer" },
      }),
      channel: "web",
      now: h.clock.now(),
    });
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE members SET status = 'removed' WHERE id = ${h.people.reviewer.memberId}`,
      ),
    );
    expect(await resolveSession(h.db, removed.token, h.clock.now())).toBeNull();
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE members SET status = 'active' WHERE id = ${h.people.reviewer.memberId}`,
      ),
    );
  });

  it("records a failed sign-in under the organization's system actor", async () => {
    await recordSignInFailure(h.db, {
      organizationSlug: h.slug,
      reason: "no member matches",
      channel: "web",
      now: h.clock.now(),
    });
    await recordSignInFailure(h.db, {
      organizationSlug: "no-such-org",
      reason: "no member matches",
      channel: "web",
      now: h.clock.now(),
    });
    const audits = await h.sql("admin", (tx) =>
      rows<{ actor_id: string | null; created_by_actor_id: string; detail: { reason: string } }>(
        tx,
        sql`SELECT actor_id, created_by_actor_id, detail FROM audit_events WHERE kind = 'sign_in.failed'`,
      ),
    );
    expect(audits).toEqual([
      {
        actor_id: null,
        created_by_actor_id: h.organization.systemActorId,
        detail: { reason: "no member matches" },
      },
    ]);
  });
});
