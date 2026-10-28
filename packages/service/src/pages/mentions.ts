import { findMentions, type ReferenceTarget, type ReferenceTargetKind } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { displayNameOf } from "../records/display-name.ts";
import { PARTY } from "../records/party.ts";
import { rows, type Tx } from "../session/index.ts";
import { integerArray } from "../sql.ts";
import { asTarget, resolveTargets, targetKey } from "./targets.ts";

/**
 * Unlinked mentions (ADR 0016, section 2), as Obsidian's are: the names in a text that could be
 * linked and are not, matched whole and exactly but for case, with no model. The candidates are
 * the Policies of the Case's Project and the Organization, the Case's Evidence, the Parties, and
 * the case numbers the text names, each read under the caller's own session, so a name they cannot
 * read is never offered. Nothing is linked here: the writer chooses each.
 */

interface Block {
  id: string;
  text: string;
  linked: { start: number; end: number }[];
}

interface Candidate {
  kind: ReferenceTargetKind;
  id: string;
  name: string;
}

/** The most Parties one text is matched against, the longest names first. */
const PARTY_LIMIT = 200;

/** Every number the text names as "Case 12". */
const caseNumbers = (text: string) =>
  [...new Set([...text.matchAll(/\bcase\s+(\d{1,9})\b/gi)].map((m) => Number(m[1])))].slice(0, 50);

async function candidates(tx: Tx, caseId: string, projectId: string, all: string) {
  const named = sql`strpos(lower(${all}), lower(n.name)) > 0`;
  const found = await rows<Candidate>(
    tx,
    sql`SELECT 'policy_version' AS kind, p.current_version_id AS id, n.name FROM policies p
          CROSS JOIN LATERAL (SELECT p.name) n
         WHERE p.current_version_id IS NOT NULL AND p.archived_at IS NULL
           AND (p.project_id IS NULL OR p.project_id = ${projectId}) AND ${named}
        UNION ALL
        SELECT DISTINCT ON (d.id) 'document_version', e.document_version_id, n.name
          FROM evidence e JOIN documents d ON d.id = e.document_id CROSS JOIN LATERAL (SELECT d.name) n
         WHERE e.case_id = ${caseId} AND e.document_version_id IS NOT NULL AND ${named}
        UNION ALL
        (SELECT 'record', r.id, n.name FROM records r JOIN objects o ON o.id = r.object_id
          CROSS JOIN LATERAL (SELECT ${displayNameOf(sql`r.id`, null)} AS name) n
         WHERE o.slug = ${PARTY.slug} AND n.name IS NOT NULL AND ${named}
         ORDER BY length(n.name) DESC LIMIT ${PARTY_LIMIT})`,
  );
  const numbers = caseNumbers(all);
  const cited =
    numbers.length === 0
      ? []
      : await rows<Candidate>(
          tx,
          sql`SELECT 'case' AS kind, id, 'Case ' || number AS name FROM cases
               WHERE project_id = ${projectId} AND number = ANY(${integerArray(numbers)})`,
        );
  return [...found, ...cited];
}

export async function unlinkedMentions(
  tx: Tx,
  at: { caseId: string; projectId: string },
  blocks: readonly Block[],
): Promise<
  { block_id: string; start: number; end: number; text: string; target: ReferenceTarget }[]
> {
  const all = blocks.map((b) => b.text).join("\n");
  if (all.trim() === "") return [];
  const offered = await candidates(tx, at.caseId, at.projectId, all);
  const keyOf = (c: Candidate) =>
    targetKey({ target_kind: c.kind, target_id: c.id, target_block_id: null });
  const readable = await resolveTargets(
    tx,
    offered.map((c) => ({ target_kind: c.kind, target_id: c.id, target_block_id: null })),
  );
  const names = offered
    .filter((c) => readable.has(keyOf(c)))
    .map((c) => ({ name: c.name, key: keyOf(c) }));
  return blocks.flatMap((b) =>
    findMentions(b.text, names, b.linked).flatMap((m) => {
      const target = readable.get(m.key);
      if (!target) return [];
      return [
        {
          block_id: b.id,
          start: m.start,
          end: m.end,
          text: b.text.slice(m.start, m.end),
          target: asTarget(target),
        },
      ];
    }),
  );
}
