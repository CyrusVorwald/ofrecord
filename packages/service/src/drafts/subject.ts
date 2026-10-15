import type { OutputOf } from "@ofrecord/schemas";
import type { listDrafts } from "@ofrecord/schemas/contracts/drafts";
import { sql } from "drizzle-orm";
import { displayNameOf } from "../records/display-name.ts";
import { one, rows, type Tx } from "../session/index.ts";

/**
 * What a Draft acts on and who outside would see it (ADR 0013, section 4): the subject every row
 * and page names first, as Attio's card heads itself "Update company / Airbnb", and the outside
 * parties a sent act reaches, the page's "Visible to …" line, as Slack's composer names a shared
 * channel's audience before sending. Read under the reader's row security, so a subject they cannot
 * see names nothing.
 */

/** What these read of a Draft: its Case, and the input that may name a Case or a Record. */
interface Acting {
  case_id: string | null;
  input: Record<string, unknown>;
}

type Subject = OutputOf<typeof listDrafts>["items"][number]["subject"];

const idIn = (input: Record<string, unknown>, key: string): string | null =>
  typeof input[key] === "string" ? (input[key] as string) : null;

/** A Draft on a Case: the Case, by its title and number, and the Requirement a decision is on. */
async function caseSubject(tx: Tx, caseId: string, requirementId: string | null) {
  const found = await one<{
    slug: string;
    number: number;
    title: string;
    requirement: string | null;
  }>(
    tx,
    sql`SELECT p.slug, c.number, c.title,
               (SELECT r->>'name' FROM process_versions pv, jsonb_array_elements(pv.definition->'requirements') r
                 WHERE pv.id = c.process_version_id AND r->>'id' = ${requirementId}) AS requirement
          FROM cases c JOIN projects p ON p.id = c.project_id WHERE c.id = ${caseId}`,
  );
  if (!found) return null;
  return {
    kind: "case" as const,
    id: caseId,
    label: found.title,
    project_slug: found.slug,
    case_number: found.number,
    case_title: found.title,
    requirement_id: found.requirement === null ? null : requirementId,
    requirement_name: found.requirement,
    object_slug: null,
  };
}

/** A Draft on a Record: the Record, by its display name, and where its page is. */
async function recordSubject(tx: Tx, recordId: string) {
  const found = await one<{ name: string | null; object: string; slug: string | null }>(
    tx,
    sql`SELECT ${displayNameOf(sql`r.id`, null)} AS name, o.slug AS object, p.slug
          FROM records r JOIN objects o ON o.id = r.object_id LEFT JOIN projects p ON p.id = r.project_id
         WHERE r.id = ${recordId}`,
  );
  if (!found) return null;
  return {
    kind: "record" as const,
    id: recordId,
    label: found.name ?? "Untitled record",
    project_slug: found.slug,
    case_number: null,
    case_title: null,
    requirement_id: null,
    requirement_name: null,
    object_slug: found.object,
  };
}

/** What the Draft acts on: its Case, else the Record its input names, else nothing named. */
export async function subjectOf(tx: Tx, row: Acting): Promise<Subject> {
  if (row.case_id) return caseSubject(tx, row.case_id, idIn(row.input, "requirement_id"));
  const recordId = idIn(row.input, "record_id");
  return recordId ? recordSubject(tx, recordId) : null;
}

/**
 * The outside parties who would see what sending does, by name: the party Record of each External
 * Participant still able to act who is asked on the Case, or was invited for the Record, as
 * `reachesOutside` reads the audience (DECISIONS.md, the four findings). Empty when none would.
 */
export async function audienceOf(tx: Tx, row: Acting) {
  const caseId = row.case_id ?? idIn(row.input, "case_id");
  const recordId = idIn(row.input, "record_id");
  if (!caseId && !recordId) return [];
  const found = await rows<{ name: string | null }>(
    tx,
    sql`SELECT DISTINCT ${displayNameOf(sql`ep.party_record_id`, null)} AS name
          FROM external_participants ep JOIN actors x ON x.id = ep.actor_id
         WHERE x.disabled_at IS NULL
           AND ((${caseId}::uuid IS NOT NULL AND EXISTS (
                  SELECT 1 FROM assignments a WHERE a.case_id = ${caseId}::uuid AND a.assignee_actor_id = ep.actor_id))
             OR ep.party_record_id = ${recordId}::uuid)
         ORDER BY 1`,
  );
  return found.flatMap((f) => (f.name ? [f.name] : []));
}
