import { randomBytes } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import {
  createSession,
  recordSignInFailure,
  resolveSession,
  revokeSession,
  SESSION_TTL_SECONDS,
} from "./sessions.ts";

describe.skipIf(!hasDatabase())("sessions", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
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

  it("keeps how the person signed in for the session's Decisions, and none when the provider said nothing", async () => {
    const at = new Date(h.clock.now().getTime() - 60_000);
    const created = await createSession(h.db, h.ports.ports.kms, {
      signedIn: await signIn(),
      signIn: { methods: ["pwd", "mfa"], contextClass: "phr", at },
      channel: "web",
      now: h.clock.now(),
    });
    expect((await resolveSession(h.db, created.token, h.clock.now()))?.signIn).toEqual({
      methods: ["pwd", "mfa"],
      contextClass: "phr",
      at,
    });
    const bare = await createSession(h.db, h.ports.ports.kms, {
      signedIn: await signIn(),
      channel: "web",
      now: h.clock.now(),
    });
    expect((await resolveSession(h.db, bare.token, h.clock.now()))?.signIn).toEqual({
      methods: null,
      contextClass: null,
      at: null,
    });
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

  it("stops resolving when the session expires, is revoked, or the member is removed or disabled", async () => {
    const signedIn = await signIn();
    const expiring = await createSession(h.db, h.ports.ports.kms, {
      signedIn,
      channel: "web",
      now: h.clock.now(),
    });
    expect(await resolveSession(h.db, expiring.token, h.clock.now())).not.toBeNull();
    const later = new Date(h.clock.now().getTime() + SESSION_TTL_SECONDS * 1000 + 1000);
    expect(await resolveSession(h.db, expiring.token, later)).toBeNull();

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
    // A second sign-out finds nothing to revoke and records nothing.
    const again = await revokeSession(h.db, h.ports.ports.kms, {
      resolved,
      channel: "web",
      now: h.clock.now(),
    });
    expect(again.idToken).toBeNull();
    const signOuts = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM audit_events WHERE kind = 'sign_out' AND subject_id = ${resolved.id}`,
      ),
    );
    expect(signOuts).toHaveLength(1);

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
    expect(await resolveSession(h.db, removed.token, h.clock.now())).not.toBeNull();
    const restore = await h.updateActor(h.people.reviewer.id, { disabled_at: h.clock.now() });
    try {
      expect(await resolveSession(h.db, removed.token, h.clock.now())).toBeNull();
    } finally {
      await restore();
    }
  });

  it("revokes the session at sign-out even when the ID token cannot be decrypted", async () => {
    const created = await createSession(h.db, h.ports.ports.kms, {
      signedIn: await signIn(),
      idToken: "id-token",
      channel: "web",
      now: h.clock.now(),
    });
    const resolved = await resolveSession(h.db, created.token, h.clock.now());
    if (!resolved) throw new Error("expected a session");
    const failing = {
      ...h.ports.ports.kms,
      decrypt: () => Promise.reject(new Error("The KMS is unreachable.")),
    };
    const ended = await revokeSession(h.db, failing, {
      resolved,
      channel: "web",
      now: h.clock.now(),
    });
    expect(ended.idToken).toBeNull();
    expect(await resolveSession(h.db, created.token, h.clock.now())).toBeNull();
  });

  it("purges a session a day past its expiry by the database clock and keeps a newer one", async () => {
    const insert = (id: string, expires: ReturnType<typeof sql>) =>
      h.sql("admin", (tx) =>
        tx.execute(
          sql`INSERT INTO sessions (id, organization_id, actor_id, token_hash, last_seen_at, expires_at, created_by_actor_id)
              VALUES (${id}, ${h.organization.organizationId}, ${h.people.approver.id}, ${randomBytes(32).toString("hex")},
                      now() - interval '2 days', ${expires}, ${h.people.approver.id})`,
        ),
      );
    const stale = uuidv7();
    const recent = uuidv7();
    await insert(stale, sql`now() - interval '25 hours'`);
    await insert(recent, sql`now() - interval '23 hours'`);
    const report = await h.worker.maintenance();
    expect(report?.sessions).toBeGreaterThanOrEqual(1);
    const left = await h.sql("admin", (tx) =>
      rows<{ id: string }>(tx, sql`SELECT id FROM sessions WHERE id IN (${stale}, ${recent})`),
    );
    expect(left.map((r) => r.id)).toEqual([recent]);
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
