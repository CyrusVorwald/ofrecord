import { createHmac, randomBytes } from "node:crypto";
import type { KmsPort } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";

/**
 * Signing to Standard Webhooks (ADR 0014, section 2; docs/security.md, Webhooks): a secret is
 * `whsec_` and 24 random bytes in base64; each message carries `webhook-id`, `webhook-timestamp`
 * (seconds since the epoch), and `webhook-signature`, `v1,` and the base64 HMAC-SHA256 under the
 * secret's bytes of `<id>.<timestamp>.<body>`, one per secret in force, space-separated, so a
 * receiver changes over during a rotation without missing a message. Secrets are kept encrypted
 * through the KMS port, bound to their Organization and owner, and only their last four characters
 * are shown again.
 */
const PREFIX = "whsec_";

export const newSigningSecret = (): string => `${PREFIX}${randomBytes(24).toString("base64")}`;

/** The last four characters, which the settings page shows so a person can tell secrets apart. */
const secretHint = (secret: string): string => secret.slice(-4);

const keyOf = (secret: string): Buffer =>
  Buffer.from(secret.startsWith(PREFIX) ? secret.slice(PREFIX.length) : secret, "base64");

/** One `v1,<base64>` signature of a message under one secret. */
const signature = (secret: string, id: string, timestamp: number, body: string): string =>
  `v1,${createHmac("sha256", keyOf(secret)).update(`${id}.${timestamp}.${body}`).digest("base64")}`;

/** The three headers a message carries, signed under every secret given. */
export function signedHeaders(
  secrets: readonly string[],
  id: string,
  timestamp: number,
  body: string,
): Record<string, string> {
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": secrets.map((s) => signature(s, id, timestamp, body)).join(" "),
  };
}

/** What a secret is bound to, so a ciphertext moved to another row or Organization does not open. */
type Owner = { organizationId: string } & (
  | { webhookId: string; installationId?: undefined }
  | { installationId: string; webhookId?: undefined }
);

const contextOf = (owner: Owner): Record<string, string> => ({
  organization_id: owner.organizationId,
  purpose: "signing_secret",
  ...(owner.webhookId ? { webhook_id: owner.webhookId } : {}),
  ...(owner.installationId ? { installation_id: owner.installationId } : {}),
});

/** Stores a new secret for its owner, encrypted; answers nothing, the caller hands the secret out once. */
export async function storeSecret(
  tx: Tx,
  kms: KmsPort,
  owner: Owner,
  secret: string,
  meta: { id: string; actorId: string; now: Date },
): Promise<void> {
  const sealed = await kms.encrypt({
    plaintext: new TextEncoder().encode(secret),
    context: contextOf(owner),
  });
  await tx.execute(
    sql`INSERT INTO signing_secrets (id, organization_id, webhook_id, installation_id, ciphertext, hint, created_at, created_by_actor_id)
        VALUES (${meta.id}, ${owner.organizationId}, ${owner.webhookId ?? null}, ${owner.installationId ?? null},
          ${Buffer.from(sealed).toString("base64")}, ${secretHint(secret)}, ${meta.now}, ${meta.actorId})`,
  );
}

/** Gives every secret of the owner still unexpired an expiry, so a new one replaces them after `at`. */
export async function expireSecrets(tx: Tx, owner: Owner, at: Date): Promise<void> {
  const column = owner.webhookId ? sql`webhook_id` : sql`installation_id`;
  await tx.execute(
    sql`UPDATE signing_secrets SET expires_at = LEAST(COALESCE(expires_at, ${at}), ${at})
         WHERE ${column} = ${owner.webhookId ?? owner.installationId} AND (expires_at IS NULL OR expires_at > ${at})`,
  );
}

/** The owner's secrets in force at `now`, newest first, decrypted to sign with. */
export async function secretsInForce(
  tx: Tx,
  kms: KmsPort,
  owner: Owner,
  now: Date,
): Promise<string[]> {
  const column = owner.webhookId ? sql`webhook_id` : sql`installation_id`;
  const found = await rows<{ ciphertext: string }>(
    tx,
    sql`SELECT ciphertext FROM signing_secrets
         WHERE ${column} = ${owner.webhookId ?? owner.installationId} AND (expires_at IS NULL OR expires_at > ${now})
         ORDER BY id DESC`,
  );
  return Promise.all(
    found.map(async (f) =>
      new TextDecoder().decode(
        await kms.decrypt({
          ciphertext: Buffer.from(f.ciphertext, "base64"),
          context: contextOf(owner),
        }),
      ),
    ),
  );
}

/** The newest secret's hint and, while an older one still signs, when it stops. */
export async function secretState(
  tx: Tx,
  owner: Owner,
  now: Date,
): Promise<{ hint: string; previousExpiresAt: Date | null }> {
  const column = owner.webhookId ? sql`webhook_id` : sql`installation_id`;
  const found = await rows<{ hint: string; expires_at: Date | null }>(
    tx,
    sql`SELECT hint, expires_at FROM signing_secrets
         WHERE ${column} = ${owner.webhookId ?? owner.installationId} AND (expires_at IS NULL OR expires_at > ${now})
         ORDER BY id DESC`,
  );
  const previous = found.slice(1).find((f) => f.expires_at !== null);
  return { hint: found[0]?.hint ?? "", previousExpiresAt: previous?.expires_at ?? null };
}
