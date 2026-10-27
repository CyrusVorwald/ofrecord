import type { OutputOf } from "@ofrecord/schemas";
import type { listDrafts } from "@ofrecord/schemas/contracts/drafts";
import { sql } from "drizzle-orm";
import { displayNameOf } from "../records/display-name.ts";
import { rows, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";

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

/**
 * Drafts on a Case: the Case, by its title and number, and the Requirement a decision is on, by
 * the name the Case's own row keeps for it, an added Requirement's included (wave 7). One statement.
 */
async function caseSubjects(tx: Tx, drafts: readonly (Acting & { id: string })[]) {
  const asked = drafts.filter((d) => d.case_id !== null);
  if (asked.length === 0) return [];
  const found = await rows<{
    id: string;
    case_id: string;
    slug: string;
    number: number;
    title: string;
    requirement_id: string | null;
    requirement: string | null;
  }>(
    tx,
    sql`SELECT d.id, c.id AS case_id, p.slug, c.number, c.title, cr.requirement_id,
               COALESCE(cr.name, cr.requirement_id) AS requirement
          FROM jsonb_to_recordset(${jsonb(
            asked.map((d) => ({
              id: d.id,
              case_id: d.case_id,
              requirement_id: idIn(d.input, "requirement_id"),
            })),
          )}) AS d(id uuid, case_id uuid, requirement_id text)
          JOIN cases c ON c.id = d.case_id JOIN projects p ON p.id = c.project_id
          LEFT JOIN case_requirements cr ON cr.case_id = c.id AND cr.requirement_id = d.requirement_id`,
  );
  return found.map(
    (f) =>
      [
        f.id,
        {
          kind: "case" as const,
          id: f.case_id,
          label: f.title,
          project_slug: f.slug,
          case_number: f.number,
          case_title: f.title,
          requirement_id: f.requirement_id,
          requirement_name: f.requirement,
          object_slug: null,
        },
      ] as const,
  );
}

/** Drafts on a Record: the Record, by its display name, and where its page is. One statement. */
async function recordSubjects(tx: Tx, drafts: readonly (Acting & { id: string })[]) {
  const asked = drafts.flatMap((d) => {
    const recordId = d.case_id === null ? idIn(d.input, "record_id") : null;
    return recordId ? [{ id: d.id, record_id: recordId }] : [];
  });
  if (asked.length === 0) return [];
  const found = await rows<{
    id: string;
    record_id: string;
    name: string | null;
    object: string;
    slug: string | null;
  }>(
    tx,
    sql`SELECT d.id, r.id AS record_id, ${displayNameOf(sql`r.id`, null)} AS name, o.slug AS object, p.slug
          FROM jsonb_to_recordset(${jsonb(asked)}) AS d(id uuid, record_id uuid)
          JOIN records r ON r.id = d.record_id JOIN objects o ON o.id = r.object_id
          LEFT JOIN projects p ON p.id = r.project_id`,
  );
  return found.map(
    (f) =>
      [
        f.id,
        {
          kind: "record" as const,
          id: f.record_id,
          label: f.name ?? "Untitled record",
          project_slug: f.slug,
          case_number: null,
          case_title: null,
          requirement_id: null,
          requirement_name: null,
          object_slug: f.object,
        },
      ] as const,
  );
}

/**
 * What each Draft acts on, by Draft id: its Case, else the Record its input names, else nothing
 * named. Two statements for any number of Drafts, as `draftCaseStandings` reads their Cases.
 */
export async function subjectsOf(
  tx: Tx,
  drafts: readonly (Acting & { id: string })[],
): Promise<Map<string, Subject>> {
  const out = new Map<string, Subject>(drafts.map((d) => [d.id, null]));
  for (const [id, subject] of [
    ...(await caseSubjects(tx, drafts)),
    ...(await recordSubjects(tx, drafts)),
  ])
    out.set(id, subject);
  return out;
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
