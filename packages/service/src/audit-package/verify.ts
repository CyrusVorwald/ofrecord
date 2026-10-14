import type { Db } from "@ofrecord/db";
import { type KmsPort, pem } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { rows, withSession } from "../session/index.ts";

/** What OfRecord's own record says of a package hash (docs/security.md, Verifying a package). */
export type PackageVerification =
  | { matches: false }
  | {
      matches: true;
      /** The numbers of the Cases the package holds, lowest first. */
      case_numbers: number[];
      /** Each time OfRecord generated a package with this hash, earliest first. */
      generated_at: string[];
      /** The key that sealed each of those, in the same order; null for one not sealed. */
      signing_key_ids: (string | null)[];
      /**
       * The trusted timestamp of each, in the same order: when the authority says it existed, and
       * the authority; null for one the deployment's profile gave no authority for.
       */
      timestamps: ({ at: string; authority: string } | null)[];
    };

const HASH = /^[0-9a-f]{64}$/;

/**
 * Whether OfRecord generated an Audit package whose `package.json` has this SHA-256, as anyone
 * holding the package may ask, signed in or not: the outside anchor its own hash lacks
 * (docs/audit-package.md, Integrity). It answers only the match, the case numbers, when each was
 * generated, and the key that sealed each; never the Organization, the Project, a title, or who asked. The session names the
 * hash and binds no Actor, so row-level security shows the ready packages with that hash, which
 * carry their case numbers, and nothing else. A malformed hash matches nothing and reads nothing.
 */
export async function verifyAuditPackage(db: Db, hash: string): Promise<PackageVerification> {
  const wanted = hash.trim().toLowerCase();
  if (!HASH.test(wanted)) return { matches: false };
  const found = await withSession(db, { auditPackageHash: wanted }, (tx) =>
    rows<{
      generated_at: Date;
      case_numbers: number[] | null;
      signing_key_id: string | null;
      timestamped_at: Date | null;
      timestamp_authority: string | null;
    }>(
      tx,
      sql`SELECT generated_at, case_numbers, signing_key_id, timestamped_at, timestamp_authority FROM audit_packages
           WHERE package_hash = ${wanted} AND status = 'ready'
           ORDER BY generated_at, id`,
    ),
  );
  const [first] = found;
  if (!first) return { matches: false };
  return {
    matches: true,
    case_numbers: first.case_numbers ?? [],
    generated_at: found.map((f) => f.generated_at.toISOString()),
    signing_key_ids: found.map((f) => f.signing_key_id),
    timestamps: found.map((f) =>
      f.timestamped_at && f.timestamp_authority
        ? { at: f.timestamped_at.toISOString(), authority: f.timestamp_authority }
        : null,
    ),
  };
}

/** One key as the deployment publishes it (docs/security.md, Signing keys). */
export interface PublishedKey {
  id: string;
  algorithm: "ES256";
  public_key_pem: string;
  certificate_pem: string;
  active_from: string;
  /** Null for the key in use; a retired key still checks what it sealed before. */
  retired_at: string | null;
}

/**
 * Every key this deployment has sealed packages with, newest first, the public halves only: what a
 * reader compares a package's signing key with, signed in or not.
 */
export async function publishedSigningKeys(
  kms: Pick<KmsPort, "signingKeys">,
): Promise<PublishedKey[]> {
  return (await kms.signingKeys()).map((k) => ({
    id: k.id,
    algorithm: k.algorithm,
    public_key_pem: pem("PUBLIC KEY", k.publicKey),
    certificate_pem: k.certificates.map((c) => pem("CERTIFICATE", c)).join(""),
    active_from: k.activeFrom.toISOString(),
    retired_at: k.retiredAt?.toISOString() ?? null,
  }));
}
