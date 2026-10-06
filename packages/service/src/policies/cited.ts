import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/** A Policy version as a Decision or an entry cites it, with its Policy's name, slug, and citation. */
interface CitedVersion {
  id: string;
  policy_id: string;
  version_number: number;
  text: string;
  /** `YYYY-MM-DD`. */
  effective_from: string;
  effective_until: string | null;
  source_url: string | null;
  saved_by_actor_id: string;
  created_at: Date;
  policy_name: string;
  policy_slug: string;
  policy_citation: string | null;
}

/** A Policy version's columns under `v`, its dates as text so no time zone touches them. */
export const policyVersionColumns = sql`v.id, v.policy_id, v.version_number, v.text, v.effective_from::text AS effective_from,
  v.effective_until::text AS effective_until, v.source_url, v.created_by_actor_id AS saved_by_actor_id, v.created_at`;

/**
 * The Policy versions `ids` names, each once, in no set order: the one read of cited versions, for
 * the Audit package and the Case page.
 */
export async function citedVersions(tx: Tx, ids: readonly string[]): Promise<CitedVersion[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  return rows<CitedVersion>(
    tx,
    sql`SELECT ${policyVersionColumns}, p.name AS policy_name, p.slug AS policy_slug, p.citation AS policy_citation
          FROM policy_versions v JOIN policies p ON p.id = v.policy_id
         WHERE v.id = ANY(${uuidArray(unique)})`,
  );
}

/**
 * A cited Policy version as the Audit package and the Case page name it: its citation, which already
 * names the Policy, else the Policy's name, then its number: "Delegation of authority, schedule A,
 * version 1".
 */
export const citedVersionText = (v: {
  policy_name: string;
  policy_citation: string | null;
  version_number: number;
}): string => `${v.policy_citation ?? v.policy_name}, version ${v.version_number}`;
