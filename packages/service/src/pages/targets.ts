import { formatOffset } from "@ofrecord/engine";
import {
  blockTexts,
  type CiteTarget,
  type PageDoc,
  type ReferenceTarget,
  type ReferenceTargetKind,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { displayNameOf } from "../records/display-name.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * What a Reference cites, read under the caller's own session, so a target they cannot read is not
 * found (ADR 0016, section 2): its name and version as a citation shows it, the text a quote is
 * chosen from, and the Case it belongs to. A target pinned to a version resolves only at that
 * version. A transcript segment is unversioned, its words never changing once written; one left out
 * of the transcript (a gap marker) or redacted has no words to cite, so it never resolves.
 */
export interface ResolvedTarget {
  kind: ReferenceTargetKind;
  id: string;
  version: number | null;
  blockId: string | null;
  label: string;
  detail: string | null;
  /** The text a span is counted in; null when it has none to quote. */
  text: string | null;
  caseId: string | null;
}

/** The key a target is resolved under: kind, id, and block. */
export const targetKey = (t: Pick<CiteTarget, "target_kind" | "target_id" | "target_block_id">) =>
  `${t.target_kind}:${t.target_id}:${t.target_block_id ?? ""}`;

const versioned = (name: string, version: number) => `${name}, version ${version}`;

/** A versioned target with text to quote from: a Policy version or an Evidence Version. */
const textTarget =
  (kind: "policy_version" | "document_version") =>
  (r: {
    id: string;
    version_number: number;
    name: string;
    text: string | null;
  }): ResolvedTarget => ({
    kind,
    id: r.id,
    version: r.version_number,
    blockId: null,
    label: versioned(r.name, r.version_number),
    detail: null,
    text: r.text,
    caseId: null,
  });

async function policyVersions(tx: Tx, ids: string[]): Promise<ResolvedTarget[]> {
  const found = await rows<{ id: string; version_number: number; text: string; name: string }>(
    tx,
    sql`SELECT v.id, v.version_number, v.text, p.name FROM policy_versions v JOIN policies p ON p.id = v.policy_id
         WHERE v.id = ANY(${uuidArray(ids)})`,
  );
  return found.map(textTarget("policy_version"));
}

async function documentVersions(tx: Tx, ids: string[]): Promise<ResolvedTarget[]> {
  const found = await rows<{
    id: string;
    version_number: number;
    name: string;
    text: string | null;
  }>(
    tx,
    sql`SELECT v.id, v.version_number, d.name, r.content AS text
          FROM document_versions v JOIN documents d ON d.id = v.document_id
          LEFT JOIN renditions r ON r.document_version_id = v.id AND r.kind = 'text'
         WHERE v.id = ANY(${uuidArray(ids)}) AND v.status = 'ready'`,
  );
  return found.map(textTarget("document_version"));
}

async function decisions(tx: Tx, ids: string[]): Promise<ResolvedTarget[]> {
  const found = await rows<{
    id: string;
    outcome: string;
    requirement_name_snapshot: string;
    number: number;
    case_id: string;
    rationale: string | null;
  }>(
    tx,
    sql`SELECT d.id, d.outcome, d.requirement_name_snapshot, c.number, d.case_id, d.rationale
          FROM decisions d JOIN cases c ON c.id = d.case_id WHERE d.id = ANY(${uuidArray(ids)})`,
  );
  return found.map((r) => ({
    kind: "decision",
    id: r.id,
    version: null,
    blockId: null,
    label: `${r.outcome} on ${r.requirement_name_snapshot}`,
    detail: `Case ${r.number}`,
    text: null,
    caseId: r.case_id,
  }));
}

/** A Requirement's name: the one it was added with, else its Process version's. */
const requirementName = sql`COALESCE(cr.spec->>'name',
  (SELECT q->>'name' FROM process_versions pv, jsonb_array_elements(pv.definition->'requirements') q
    WHERE pv.id = c.process_version_id AND q->>'id' = cr.requirement_id LIMIT 1), cr.requirement_id)`;

async function requirements(tx: Tx, ids: string[]): Promise<ResolvedTarget[]> {
  const found = await rows<{ id: string; name: string; number: number; case_id: string }>(
    tx,
    sql`SELECT cr.id, ${requirementName} AS name, c.number, cr.case_id
          FROM case_requirements cr JOIN cases c ON c.id = cr.case_id WHERE cr.id = ANY(${uuidArray(ids)})`,
  );
  return found.map((r) => ({
    kind: "case_requirement",
    id: r.id,
    version: null,
    blockId: null,
    label: r.name,
    detail: `Case ${r.number}`,
    text: null,
    caseId: r.case_id,
  }));
}

/**
 * The frozen Versions of pages: each with its page's title and the revision it froze, which a
 * block of it is read from. A page's Version names its page and revision as its source.
 */
async function frozenPages(tx: Tx, ids: string[]) {
  return rows<{
    id: string;
    version_number: number;
    title: string;
    case_id: string;
    number: number;
    content: PageDoc;
  }>(
    tx,
    sql`SELECT v.id, v.version_number, p.title, p.case_id, c.number, r.content
          FROM document_versions v
          JOIN pages p ON p.id = v.source_item_id::uuid AND p.document_id = v.document_id
          JOIN page_revisions r ON r.id = v.source_version::uuid AND r.page_id = p.id
          JOIN cases c ON c.id = p.case_id
         WHERE v.id = ANY(${uuidArray(ids)}) AND v.source = 'authored' AND v.status = 'ready'`,
  );
}

async function pageBlocks(
  tx: Tx,
  wanted: { id: string; blockId: string | null }[],
): Promise<ResolvedTarget[]> {
  const versions = new Map(
    (await frozenPages(tx, [...new Set(wanted.map((w) => w.id))])).map((v) => [v.id, v]),
  );
  return wanted.flatMap(({ id, blockId }): ResolvedTarget[] => {
    const v = versions.get(id);
    const text = v && blockId !== null ? blockTexts(v.content).get(blockId) : undefined;
    if (!v || text === undefined) return [];
    return [
      {
        kind: "page_block",
        id,
        version: v.version_number,
        blockId,
        label: versioned(v.title, v.version_number),
        detail: text.slice(0, 120),
        text,
        caseId: v.case_id,
      },
    ];
  });
}

/** Records by their display name now, and the Object they are of: a Party, for an unlinked mention. */
async function records(tx: Tx, ids: string[]): Promise<ResolvedTarget[]> {
  const found = await rows<{ id: string; name: string | null; object: string }>(
    tx,
    sql`SELECT r.id, ${displayNameOf(sql`r.id`, null)} AS name, o.name AS object
          FROM records r JOIN objects o ON o.id = r.object_id WHERE r.id = ANY(${uuidArray(ids)})`,
  );
  return found.map((r) => ({
    kind: "record",
    id: r.id,
    version: null,
    blockId: null,
    label: r.name ?? r.object,
    detail: r.object,
    text: null,
    caseId: null,
  }));
}

/** Cases by their number, titled as their list titles them. */
async function cases(tx: Tx, ids: string[]): Promise<ResolvedTarget[]> {
  const found = await rows<{ id: string; number: number; title: string }>(
    tx,
    sql`SELECT id, number, title FROM cases WHERE id = ANY(${uuidArray(ids)})`,
  );
  return found.map((c) => ({
    kind: "case",
    id: c.id,
    version: null,
    blockId: null,
    label: `Case ${c.number}`,
    detail: c.title,
    text: null,
    caseId: c.id,
  }));
}

/**
 * Transcript segments by their Meeting's title and the moment in it, said by whom: read under the
 * caller's session, so only a Member attendee who reads every Case the Meeting is about finds one
 * (ADR 0018, section 7). A segment left out of the transcript or redacted is not found.
 */
async function transcriptSegments(tx: Tx, ids: string[]): Promise<ResolvedTarget[]> {
  const found = await rows<{
    id: string;
    text: string;
    starts_ms: number;
    speaker_label: string | null;
    title: string;
    case_id: string | null;
  }>(
    tx,
    sql`SELECT s.id, s.text, s.starts_ms, s.speaker_label, m.title,
               (SELECT mc.case_id FROM meeting_cases mc WHERE mc.meeting_id = m.id ORDER BY mc.position, mc.id LIMIT 1) AS case_id
          FROM transcript_segments s JOIN meetings m ON m.id = s.meeting_id
         WHERE s.id = ANY(${uuidArray(ids)}) AND s.excluded_attendee_id IS NULL AND s.redacted_at IS NULL`,
  );
  return found.map((r) => ({
    kind: "transcript_segment",
    id: r.id,
    version: null,
    blockId: null,
    label: `${r.title} at ${formatOffset(r.starts_ms)}`,
    detail: r.speaker_label ? `${r.speaker_label}: ${r.text.slice(0, 120)}` : r.text.slice(0, 120),
    text: r.text,
    caseId: r.case_id,
  }));
}

/** Each target the caller can read, by `targetKey`; one they cannot, or that is gone, is absent. */
export async function resolveTargets(
  tx: Tx,
  targets: readonly Pick<CiteTarget, "target_kind" | "target_id" | "target_block_id">[],
): Promise<Map<string, ResolvedTarget>> {
  const ids = (kind: ReferenceTargetKind) => [
    ...new Set(targets.filter((t) => t.target_kind === kind).map((t) => t.target_id)),
  ];
  const found: ResolvedTarget[] = [];
  const read: [ReferenceTargetKind, (tx: Tx, ids: string[]) => Promise<ResolvedTarget[]>][] = [
    ["policy_version", policyVersions],
    ["document_version", documentVersions],
    ["decision", decisions],
    ["case_requirement", requirements],
    ["record", records],
    ["case", cases],
    ["transcript_segment", transcriptSegments],
  ];
  for (const [kind, reader] of read) {
    const wanted = ids(kind);
    if (wanted.length > 0) found.push(...(await reader(tx, wanted)));
  }
  const blocks = targets
    .filter((t) => t.target_kind === "page_block")
    .map((t) => ({ id: t.target_id, blockId: t.target_block_id }));
  if (blocks.length > 0) found.push(...(await pageBlocks(tx, blocks)));
  return new Map(
    found.map((r) => [
      targetKey({ target_kind: r.kind, target_id: r.id, target_block_id: r.blockId }),
      r,
    ]),
  );
}

export const asTarget = (r: ResolvedTarget): ReferenceTarget => ({
  target_kind: r.kind,
  target_id: r.id,
  target_version: r.version,
  target_block_id: r.blockId,
  label: r.label,
  detail: r.detail,
  // A block of a frozen page is cited whole, by its id.
  quotable: r.kind !== "page_block" && r.text !== null && r.text !== "",
});

/** The most targets the picker lists at once. */
const PICKER_LIMIT = 50;

/**
 * What a writer on a Case may cite (docs/client-architecture.md, Pages and references), among what
 * they can read: the current Policy versions of its Project and the Organization and those its
 * Decisions cite, its Evidence versions, its Decisions and Requirements, the blocks of its frozen
 * pages, and the segments of its Meetings' transcripts with words in them (never a gap where an
 * attendee was left out), each matching every word given.
 */
export async function caseTargets(
  tx: Tx,
  caseId: string,
  projectId: string,
  filter: { q?: string | undefined; kind?: ReferenceTargetKind | undefined },
): Promise<ReferenceTarget[]> {
  const ids = await rows<{ kind: ReferenceTargetKind; id: string; block_id: string | null }>(
    tx,
    sql`SELECT 'policy_version' AS kind, p.current_version_id AS id, NULL AS block_id FROM policies p
         WHERE p.current_version_id IS NOT NULL AND p.archived_at IS NULL AND (p.project_id IS NULL OR p.project_id = ${projectId})
        UNION SELECT 'policy_version', unnest(d.policy_version_ids), NULL FROM decisions d WHERE d.case_id = ${caseId}
        UNION SELECT 'document_version', e.document_version_id, NULL FROM evidence e WHERE e.case_id = ${caseId} AND e.document_version_id IS NOT NULL
        UNION SELECT 'decision', d.id, NULL FROM decisions d WHERE d.case_id = ${caseId}
        UNION SELECT 'case_requirement', cr.id, NULL FROM case_requirements cr WHERE cr.case_id = ${caseId} AND cr.status <> 'not_applicable'
        UNION SELECT 'page_block', v.id, b.id
          FROM pages p JOIN document_versions v ON v.document_id = p.document_id AND v.source = 'authored'
          JOIN page_revisions r ON r.id = v.source_version::uuid
          CROSS JOIN LATERAL jsonb_path_query(r.content, 'strict $.content[*] ? (@.type == "heading").attrs.id') AS j(raw)
          CROSS JOIN LATERAL (SELECT j.raw #>> '{}' AS id) b
         WHERE p.case_id = ${caseId}
        UNION SELECT 'transcript_segment', s.id, NULL
          FROM meeting_cases mc JOIN transcript_segments s ON s.meeting_id = mc.meeting_id
         WHERE mc.case_id = ${caseId} AND s.excluded_attendee_id IS NULL AND s.redacted_at IS NULL AND s.text <> ''`,
  );
  const wanted = ids.filter((t) => !filter.kind || t.kind === filter.kind);
  const resolved = await resolveTargets(
    tx,
    wanted.map((t) => ({ target_kind: t.kind, target_id: t.id, target_block_id: t.block_id })),
  );
  const words = (filter.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return [...resolved.values()]
    .filter((r) => {
      const haystack = `${r.label} ${r.detail ?? ""}`.toLowerCase();
      return words.every((w) => haystack.includes(w));
    })
    .slice(0, PICKER_LIMIT)
    .map(asTarget);
}

/** One target with its text, as the picker reads it to choose a quote. */
export function targetWithText(r: ResolvedTarget) {
  return { ...asTarget(r), text: r.text };
}
