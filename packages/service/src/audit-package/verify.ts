import type { Db } from "@ofrecord/db";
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
    };

const HASH = /^[0-9a-f]{64}$/;

/**
 * Whether OfRecord generated an Audit package whose `package.json` has this SHA-256, as anyone
 * holding the package may ask, signed in or not: the outside anchor its own hash lacks
 * (docs/audit-package.md, Integrity). It answers only the match, the case numbers, and when each
 * was generated; never the Organization, the Project, a title, or who asked. The session names the
 * hash and binds no Actor, so row-level security shows the ready packages with that hash, which
 * carry their case numbers, and nothing else. A malformed hash matches nothing and reads nothing.
 */
export async function verifyAuditPackage(db: Db, hash: string): Promise<PackageVerification> {
  const wanted = hash.trim().toLowerCase();
  if (!HASH.test(wanted)) return { matches: false };
  const found = await withSession(db, { auditPackageHash: wanted }, (tx) =>
    rows<{ generated_at: Date; case_numbers: number[] | null }>(
      tx,
      sql`SELECT generated_at, case_numbers FROM audit_packages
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
  };
}
