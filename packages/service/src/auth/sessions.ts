import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import type { KmsPort } from "@ofrecord/ports";
import type { Channel } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { findOrganization, type SignedIn } from "../bootstrap.ts";
import type { ActingActor, SignIn } from "../registry/definition.ts";
import { seal, unseal } from "../sealed.ts";
import { type BoundSession, one, withSession } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { hashSecret, newSecret } from "./secrets.ts";

/**
 * Browser sessions (docs/security.md, sessions): an opaque random token in a cookie, stored as its
 * SHA-256 hash, valid a fixed twelve hours, revocable. The identity provider's ID token is kept encrypted through the
 * KMS port so sign-out can hand the provider its hint. Sessions are not registry operations: like
 * `signIn`, they run before a session exists or end one.
 */
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
/** `last_seen_at` is written at most this often, so a busy session does not write on every request. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

interface CreatedSession {
  id: string;
  /** The raw token, shown once; only its hash is stored. */
  token: string;
  expiresAt: Date;
}

/** What a session's ID token is sealed bound to: its own session. */
const idTokenContext = (sessionId: string) => ({ purpose: "id-token", session_id: sessionId });

export async function createSession(
  db: Db,
  kms: KmsPort,
  input: {
    signedIn: SignedIn;
    idToken?: string | undefined;
    /** How the person signed in, as the provider said; kept for the Decisions they record. */
    signIn?: SignIn | undefined;
    channel: Channel;
    now: Date;
  },
): Promise<CreatedSession> {
  const id = uuidv7();
  const token = newSecret();
  const expiresAt = new Date(input.now.getTime() + SESSION_TTL_SECONDS * 1000);
  const encrypted = input.idToken ? await seal(kms, input.idToken, idTokenContext(id)) : null;
  const { session, actor } = input.signedIn;
  const signIn = input.signIn;
  await withSession(db, session, async (tx) => {
    await tx.execute(
      sql`INSERT INTO sessions (id, organization_id, actor_id, token_hash, id_token_encrypted, sign_in_methods, sign_in_context_class, signed_in_at, last_seen_at, expires_at, created_by_actor_id)
          VALUES (${id}, ${session.organizationId}, ${actor.id}, ${hashSecret(token)}, ${encrypted},
                  ${signIn?.methods ? textArray(signIn.methods) : null}, ${signIn?.contextClass ?? null}, ${signIn?.at ?? null},
                  ${input.now}, ${expiresAt}, ${actor.id})`,
    );
    const scope = { organizationId: session.organizationId, actorId: actor.id, now: input.now };
    await audit(tx, scope, {
      kind: "sign_in.succeeded",
      actorId: actor.id,
      channel: input.channel,
      subjectKind: "session",
      subjectId: id,
      // How the person signed in, kept as long as the audit log is, so the sign-in settings count
      // the last 30 days after the session itself is gone (runtime R2-16).
      detail: { methods: signIn?.methods ?? null, context_class: signIn?.contextClass ?? null },
    });
  });
  return { id, token, expiresAt };
}

export interface ResolvedSession {
  id: string;
  session: BoundSession;
  actor: ActingActor;
  member: { id: string; email: string };
  expiresAt: Date;
  /** How the person signed in, as the provider said when the session began. */
  signIn: SignIn;
}

/**
 * The session a token names, or null: unknown, expired, revoked, or its Member no longer active.
 * The row is found by its hash before an Actor is bound, then the Member is checked under the
 * session itself, so a removed Member's cookie stops working at once; a disabled Actor's session
 * is bound to nothing, so it sees no Member at all.
 */
export async function resolveSession(
  db: Db,
  token: string,
  now: Date,
): Promise<ResolvedSession | null> {
  const tokenHash = hashSecret(token);
  const row = await withSession(db, { sessionTokenHash: tokenHash }, (tx) =>
    one<{
      id: string;
      organization_id: string;
      actor_id: string;
      expires_at: Date;
      revoked_at: Date | null;
      last_seen_at: Date;
      sign_in_methods: string[] | null;
      sign_in_context_class: string | null;
      signed_in_at: Date | null;
    }>(
      tx,
      sql`SELECT id, organization_id, actor_id, expires_at, revoked_at, last_seen_at, sign_in_methods, sign_in_context_class, signed_in_at FROM sessions WHERE token_hash = ${tokenHash}`,
    ),
  );
  if (!row || row.revoked_at || row.expires_at.getTime() <= now.getTime()) return null;
  const session: BoundSession = { organizationId: row.organization_id, actorId: row.actor_id };
  const member = await withSession(db, session, async (tx) => {
    const found = await one<{ id: string; email: string; status: string; display_name: string }>(
      tx,
      sql`SELECT m.id, m.email, m.status, a.display_name FROM members m JOIN actors a ON a.id = m.actor_id
           WHERE m.actor_id = ${row.actor_id}`,
    );
    if (
      found?.status === "active" &&
      now.getTime() - row.last_seen_at.getTime() > TOUCH_INTERVAL_MS
    ) {
      // Concurrent requests carry different instants; the earlier one updates nothing rather than
      // tripping the trigger that keeps last_seen_at moving forward.
      await tx.execute(
        sql`UPDATE sessions SET last_seen_at = ${now} WHERE id = ${row.id} AND last_seen_at < ${now}`,
      );
    }
    return found;
  });
  if (member?.status !== "active") return null;
  return {
    id: row.id,
    session,
    actor: { id: row.actor_id, kind: "member", displayName: member.display_name },
    member: { id: member.id, email: member.email },
    expiresAt: row.expires_at,
    signIn: {
      methods: row.sign_in_methods,
      contextClass: row.sign_in_context_class,
      at: row.signed_in_at,
    },
  };
}

/**
 * Ends the session and returns the ID token the provider issued, for the sign-out hint. The token is
 * decrypted after the revocation commits: the hint is a courtesy, and a KMS that fails must not keep
 * the session alive.
 */
export async function revokeSession(
  db: Db,
  kms: KmsPort,
  input: {
    resolved: Pick<ResolvedSession, "id" | "session" | "actor">;
    channel: Channel;
    now: Date;
  },
): Promise<{ idToken: string | null }> {
  const { resolved } = input;
  const encrypted = await withSession(db, resolved.session, async (tx) => {
    const row = await one<{ id_token_encrypted: string | null }>(
      tx,
      sql`UPDATE sessions SET revoked_at = ${input.now} WHERE id = ${resolved.id} AND revoked_at IS NULL RETURNING id_token_encrypted`,
    );
    // A second sign-out of the same session finds nothing to revoke and records nothing.
    if (!row) return null;
    const actorId = resolved.actor.id;
    const scope = { organizationId: resolved.session.organizationId, actorId, now: input.now };
    await audit(tx, scope, {
      kind: "sign_out",
      actorId,
      channel: input.channel,
      subjectKind: "session",
      subjectId: resolved.id,
    });
    return row.id_token_encrypted;
  });
  if (!encrypted) return { idToken: null };
  try {
    return { idToken: await unseal(kms, z.string(), encrypted, idTokenContext(resolved.id)) };
  } catch {
    // The session is already revoked; without the token the provider's session ends on its own.
    return { idToken: null };
  }
}

/**
 * A failed sign-in is recorded under the Organization's system Actor before any session exists
 * (docs/tenancy-and-authorization.md). Nothing is recorded when the slug names no Organization.
 */
export async function recordSignInFailure(
  db: Db,
  input: { organizationSlug: string; reason: string; channel: Channel; now: Date },
): Promise<void> {
  const organization = await findOrganization(db, input.organizationSlug);
  if (!organization) return;
  await withSession(db, { organizationId: organization.id }, (tx) =>
    audit(
      tx,
      { organizationId: organization.id, actorId: organization.systemActorId, now: input.now },
      {
        kind: "sign_in.failed",
        actorId: null,
        channel: input.channel,
        detail: { reason: input.reason },
      },
    ),
  );
}
