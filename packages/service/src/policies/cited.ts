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

/**
 * The Policy versions `ids` names, each once, in no set order: the one read of cited versions, for
 * the Audit package and the Case page.
 */
export async function citedVersions(tx: Tx, ids: readonly string[]): Promise<CitedVersion[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  return rows<CitedVersion>(
    tx,
    sql`SELECT v.id, v.policy_id, v.version_number, v.text, v.effective_from::text AS effective_from, v.effective_until::text AS effective_until,
               v.source_url, v.saved_by_actor_id, v.created_at, p.name AS policy_name, p.slug AS policy_slug, p.citation AS policy_citation
          FROM policy_versions v JOIN policies p ON p.id = v.policy_id
         WHERE v.id = ANY(${uuidArray(unique)})`,
  );
}
