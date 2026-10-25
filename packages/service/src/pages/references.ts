import { uuidv7 } from "@ofrecord/db/ids";
import { resolvesAt } from "@ofrecord/engine";
import {
  blockTexts,
  type CitedByRow,
  type CiteTarget,
  citationsIn,
  type PageDoc,
  type ReferenceSourceKind,
  type ReferenceTargetKind,
  referencesOf,
  type WrittenCitation,
  withoutCiteLinks,
} from "@ofrecord/schemas";
import { commentCitations } from "@ofrecord/schemas/comment-markdown";
import { sql } from "drizzle-orm";
import { invalidFields } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { one, type Tx } from "../session/index.ts";
import { resolveTargets, targetKey } from "./targets.ts";

/**
 * Reference rows (ADR 0016, section 2): written in the citing text's transaction from the text
 * itself, a page revision's from its reference nodes and a Comment's or a reason's from its cite
 * links, never sent apart from it. Cited by is read back from them.
 */

/** Where the citing text lives: its kind and id, and the Case or Record it is about. */
export interface CitingSource {
  kind: ReferenceSourceKind;
  id: string;
  projectId: string | null;
  caseId: string | null;
  recordId: string | null;
}

/** One reference to write: what it cites and where it stands in the citing text. */
export interface Citation extends CiteTarget {
  blockId: string | null;
  start: number;
  end: number;
  quote: string | null;
}

const CANNOT_CITE = "You cannot cite that: it was not found, or you cannot read it.";

/**
 * Refuses a citation the writer cannot read or that is not found at the version it names, at the
 * field the text came in. Only what the writer adds is held to this; a citation kept from the text
 * as it stood was checked when it was written.
 */
export async function requireCitable(
  tx: Tx,
  citations: readonly CiteTarget[],
  field: string,
): Promise<void> {
  if (citations.length === 0) return;
  const resolved = await resolveTargets(tx, citations);
  const missing = citations.filter(
    (c) => !resolvesAt(resolved.get(targetKey(c)), c.target_version),
  );
  if (missing.length > 0) throw invalidFields([{ path: [field], message: CANNOT_CITE }]);
}

/** What writing references needs: the transaction, its Organization, and the instant. */
export interface ReferenceWriter {
  tx: Tx;
  organizationId: string;
  now: Date;
}

/** Each citation of a text, written as the session's own Actor, who wrote the text. */
export async function writeReferences(
  ctx: ReferenceWriter,
  source: CitingSource,
  citations: readonly Citation[],
): Promise<void> {
  for (const c of citations) {
    await ctx.tx.execute(
      sql`INSERT INTO text_references (id, organization_id, project_id, case_id, record_id, source_kind, source_id, block_id, source_start, source_end,
            target_kind, target_id, target_version, target_block_id, target_start, target_end, quote_hash, created_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.organizationId}, ${source.projectId}, ${source.caseId}, ${source.recordId}, ${source.kind}, ${source.id},
            ${c.blockId}, ${c.start}, ${c.end}, ${c.target_kind}, ${c.target_id}, ${c.target_version}, ${c.target_block_id},
            ${c.target_start}, ${c.target_end}, ${c.quote === null ? null : sha256Hex(c.quote)}, ${ctx.now}, (SELECT app_actor_id()))`,
    );
  }
}

/** A page's citations, from its reference nodes. */
export const pageCitations = (doc: PageDoc): Citation[] =>
  referencesOf(doc).map((r) => ({
    target_kind: r.attrs.target_kind,
    target_id: r.attrs.target_id,
    target_version: r.attrs.target_version,
    target_block_id: r.attrs.target_block_id,
    target_start: r.attrs.target_start,
    target_end: r.attrs.target_end,
    quote: r.attrs.quote,
    blockId: r.block_id,
    start: r.start,
    end: r.end,
  }));

/**
 * Each citation written in a Comment's Markdown or a reason with its quote: the cited span as the
 * writer reads it now, so its hash is the target's when written.
 */
async function quoted(tx: Tx, written: readonly WrittenCitation[]): Promise<Citation[]> {
  if (written.length === 0) return [];
  const resolved = await resolveTargets(tx, written);
  return written.map((c) => {
    const target = resolved.get(targetKey(c));
    const quote =
      c.target_start !== null && c.target_end !== null && target?.text
        ? target.text.slice(c.target_start, c.target_end)
        : null;
    return { ...c, blockId: null, quote: quote || null };
  });
}

const UNWRITTEN_CITE = "Write each citation as the editor does: a label on one line and its link.";

/**
 * Writes the references of a Comment's or a reason's text, refusing at `field` a citation the
 * writer cannot read, in the transaction that writes the text. A Comment's citations are the ones
 * its reader draws, never a link it shows as code, and a citation drawn in a form the record cannot
 * hold is refused, so none skips the read check; a reason is plain text with cite links.
 */
export async function referencesOfText(
  ctx: ReferenceWriter,
  source: CitingSource,
  text: string,
  field: string,
): Promise<void> {
  const written = source.kind === "comment_version" ? commentCitations(text) : citationsIn(text);
  if (written === null) throw invalidFields([{ path: [field], message: UNWRITTEN_CITE }]);
  const found = await quoted(ctx.tx, written);
  if (found.length === 0) return;
  await requireCitable(ctx.tx, found, field);
  await writeReferences(ctx, source, found);
}

// Cited by ------------------------------------------------------------------------------------------

/** A reference with the text that cites it, each join read as the reader may read it. */
const citingFrom = sql`text_references t
  LEFT JOIN page_revisions r ON t.source_kind = 'page_revision' AND r.id = t.source_id
  LEFT JOIN pages p ON p.id = r.page_id
  LEFT JOIN comment_versions cv ON t.source_kind = 'comment_version' AND cv.id = t.source_id
  LEFT JOIN comments cm ON cm.id = cv.comment_id
  LEFT JOIN decisions d ON t.source_kind = 'case_history' AND d.history_id = t.source_id
  LEFT JOIN cases c ON c.id = t.case_id`;

/**
 * The citations Cited by lists: a page's from its head alone, a Comment's from its newest body
 * while it lives, and every reason's, each only where row-level security lets the reader read the
 * citing text. Each reference is tested on its own row, so the cost follows the target's citations,
 * never every comment's versions (a newer version found through `(comment_id, created_at)`).
 */
const current = sql`((t.source_kind = 'page_revision' AND p.head_revision_id = r.id AND p.archived_at IS NULL)
   OR (t.source_kind = 'comment_version' AND cm.id IS NOT NULL AND cm.deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM comment_versions n
                        WHERE n.comment_id = cv.comment_id AND (n.created_at, n.id) > (cv.created_at, cv.id)))
   OR t.source_kind = 'case_history')`;

interface CitingRow {
  id: string;
  source_kind: ReferenceSourceKind;
  source_id: string;
  project_id: string | null;
  case_id: string | null;
  record_id: string | null;
  block_id: string | null;
  source_start: number;
  source_end: number;
  target_version: number | null;
  target_start: number | null;
  target_end: number | null;
  created_at: Date;
  created_by_actor_id: string;
  page_id: string | null;
  page_title: string | null;
  case_number: number | null;
  comment_id: string | null;
  citing_text: unknown;
}

/** The sentence around a span of a text, at most 300 characters, with each cite link as its label. */
function sentenceAt(text: string, start: number, end: number): string {
  const boundaries = [...text.slice(0, start).matchAll(/[.!?](?=\s)|\n/g)];
  const last = boundaries.at(-1);
  const from = last === undefined ? 0 : (last.index ?? 0) + 1;
  const stop = text.slice(end).search(/[.!?](\s|$)|\n/);
  const to = stop === -1 ? text.length : end + stop + 1;
  const sentence = withoutCiteLinks(text.slice(from, to)).trim();
  return sentence.length > 300 ? `${sentence.slice(0, 299)}…` : sentence;
}

/** The text a citation stands in: its page block's, or its Comment's or reason's Markdown. */
const citingText = (row: CitingRow): string =>
  row.source_kind === "page_revision"
    ? (blockTexts(row.citing_text as PageDoc).get(row.block_id ?? "") ?? "")
    : typeof row.citing_text === "string"
      ? row.citing_text
      : "";

const asCitedBy = (row: CitingRow): CitedByRow => ({
  reference_id: row.id,
  source_kind: row.source_kind,
  source_id: row.source_id,
  project_id: row.project_id,
  case_id: row.case_id,
  record_id: row.record_id,
  page_id: row.page_id,
  page_title: row.page_title,
  case_number: row.case_number,
  comment_id: row.comment_id,
  target_version: row.target_version,
  target_start: row.target_start,
  target_end: row.target_end,
  sentence: sentenceAt(citingText(row), row.source_start, row.source_end),
  created_at: row.created_at.toISOString(),
  created_by_actor_id: row.created_by_actor_id,
});

/**
 * Everything that cites a target, newest first, with the sentence that cites it, counted over what
 * the reader may read: row-level security reads each reference as its citing text.
 */
export async function citedBy(
  tx: Tx,
  input: {
    target_kind: ReferenceTargetKind;
    target_id: string;
    limit: number;
    cursor?: string | undefined;
  },
): Promise<{ items: CitedByRow[]; next_cursor: string | null; total: number | null }> {
  const where = sql`t.target_kind = ${input.target_kind} AND t.target_id = ${input.target_id} AND ${current}`;
  const total =
    input.cursor === undefined
      ? ((
          await one<{ n: number }>(
            tx,
            sql`SELECT count(*)::int AS n FROM ${citingFrom} WHERE ${where}`,
          )
        )?.n ?? 0)
      : null;
  const found = await pagedRowsBy<CitingRow>(
    tx,
    input,
    {
      name: "list-cited-by",
      direction: "desc",
      keys: [instantKey(sql`t.created_at`), idKey(sql`t.id`)],
    },
    (
      p,
    ) => sql`SELECT t.id, t.source_kind, t.source_id, t.project_id, t.case_id, t.record_id, t.block_id, t.source_start, t.source_end,
               t.target_version, t.target_start, t.target_end, t.created_at, t.created_by_actor_id,
               p.id AS page_id, p.title AS page_title, c.number AS case_number, cv.comment_id,
               COALESCE(r.content, to_jsonb(cv.body), to_jsonb(d.rationale)) AS citing_text${p.keys}
          FROM ${citingFrom}
         WHERE ${where} AND ${p.after} ${p.tail}`,
  );
  return { items: found.items.map(asCitedBy), next_cursor: found.next_cursor, total };
}
