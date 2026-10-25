import { caseLabel, formatOffset, type Standing, standingOf } from "@ofrecord/engine";
import {
  blockTexts,
  type CiteTarget,
  type PageDoc,
  type ReferenceTarget,
  type ReferenceTargetKind,
} from "@ofrecord/schemas";
import { type Landing, landingHref } from "@ofrecord/schemas/citation-landing";
import { type ContextSource, contextSourceWords } from "@ofrecord/schemas/context";
import { type SQL, sql } from "drizzle-orm";
import { sha256Hex } from "../hash.ts";
import { displayNameOf } from "../records/display-name.ts";
import { rows, type Tx } from "../session/index.ts";
import { containing, uuidArray } from "../sql.ts";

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
  /** What replaced it since, in words, as an answer's citation names it; null while it stands. */
  newer: string | null;
  /** Its text is edited in place (a Comment), so an answer compares the text it read. */
  editable: boolean;
  /** A transcript segment's meeting, moment, and speaker, for its quote and a jump to it. */
  moment?: { meeting_id: string; starts_ms: number; speaker: string | null };
  /** Where it opens, before its Project is named; absent when it has no place of its own. */
  place?: Place;
  /** The app path it opens at (`landingHref`), the same for every surface; null when none. */
  href: string | null;
}

type WithoutProject<L> = L extends Landing ? Omit<L, "project_slug"> : never;
/** A landing whose Project is its Case's, or, where it names one, that Project or none. */
type Place = WithoutProject<Landing> & { project_slug?: string | null };
type Resolving = Omit<ResolvedTarget, "href">;

/** The key a target is resolved under: kind, id, and block. */
export const targetKey = (t: Pick<CiteTarget, "target_kind" | "target_id" | "target_block_id">) =>
  `${t.target_kind}:${t.target_id}:${t.target_block_id ?? ""}`;

/**
 * A versioned target's name, "Desk quote, version 2". It and the three names below are what a
 * citation shows, built once here for the resolver and for the assistant's sources, which name each
 * row they read the same way (quality F-18).
 */
export const versioned = (name: string, version: number) => `${name}, version ${version}`;

/** An Evidence item by its Document and version, or its Form. */
export const evidenceLabel = (e: {
  document_name: string | null;
  version_number: number | null;
  form_name: string | null;
}): string =>
  e.document_name !== null && e.version_number !== null
    ? versioned(e.document_name, e.version_number)
    : e.form_name || "Form response";

/** A Comment by its author. */
export const commentLabel = (author: string): string => `Comment by ${author}`;

/** A history entry by its place in its Case's history. */
export const historyLabel = (sequence: number, caseNumber: number): string =>
  `History entry ${sequence} of ${caseLabel(caseNumber)}`;

/** A versioned target with text to quote from: a Policy version or an Evidence Version. */
const textTarget =
  (kind: "policy_version" | "document_version") =>
  (r: {
    id: string;
    version_number: number;
    name: string;
    text: string | null;
    policy_slug?: string;
    project_slug?: string | null;
  }): Resolving => ({
    kind,
    id: r.id,
    version: r.version_number,
    blockId: null,
    label: versioned(r.name, r.version_number),
    detail: null,
    text: r.text,
    caseId: null,
    newer: null,
    editable: false,
    ...(r.policy_slug === undefined
      ? {}
      : {
          place: {
            to: "policy",
            policy_slug: r.policy_slug,
            version: r.version_number,
            project_slug: r.project_slug ?? null,
          },
        }),
  });

async function policyVersions(tx: Tx, ids: string[]): Promise<Resolving[]> {
  const found = await rows<{
    id: string;
    version_number: number;
    text: string;
    name: string;
    policy_slug: string;
    project_slug: string | null;
  }>(
    tx,
    sql`SELECT v.id, v.version_number, v.text, p.name, p.slug AS policy_slug,
               (SELECT pr.slug FROM projects pr WHERE pr.id = p.project_id) AS project_slug
          FROM policy_versions v JOIN policies p ON p.id = v.policy_id
         WHERE v.id = ANY(${uuidArray(ids)})`,
  );
  return found.map(textTarget("policy_version"));
}

async function documentVersions(tx: Tx, ids: string[]): Promise<Resolving[]> {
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

async function decisions(tx: Tx, ids: string[]): Promise<Resolving[]> {
  const found = await rows<{
    id: string;
    outcome: string;
    requirement_name_snapshot: string;
    number: number;
    case_id: string;
    requirement_id: string;
    rationale: string | null;
    superseded: boolean;
  }>(
    tx,
    sql`SELECT d.id, d.outcome, d.requirement_name_snapshot, c.number, d.case_id, cr.requirement_id, d.rationale,
               d.superseded_by_history_id IS NOT NULL AS superseded
          FROM decisions d JOIN cases c ON c.id = d.case_id
          JOIN case_requirements cr ON cr.id = d.case_requirement_id
         WHERE d.id = ANY(${uuidArray(ids)})`,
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
    newer: r.superseded ? "Decided again since" : null,
    editable: false,
    place: { to: "case", case_id: r.case_id, requirement: r.requirement_id },
  }));
}

/** A Requirement's name as its Case's row keeps it (the added spec's, else its version's), else its id. */
const requirementName = sql`COALESCE(cr.name, cr.requirement_id)`;

async function requirements(tx: Tx, ids: string[]): Promise<Resolving[]> {
  const found = await rows<{
    id: string;
    name: string;
    number: number;
    case_id: string;
    requirement_id: string;
  }>(
    tx,
    sql`SELECT cr.id, ${requirementName} AS name, c.number, cr.case_id, cr.requirement_id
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
    newer: null,
    editable: false,
    place: { to: "case", case_id: r.case_id, requirement: r.requirement_id },
  }));
}

/**
 * The frozen Versions of pages: each with its page's title and the revision it froze, which a
 * block of it is read from. A page's Version names its page and revision as its source.
 */
async function frozenPages(tx: Tx, ids: string[]) {
  return rows<{
    id: string;
    page_id: string;
    version_number: number;
    title: string;
    case_id: string;
    number: number;
    content: PageDoc;
  }>(
    tx,
    sql`SELECT v.id, p.id AS page_id, v.version_number, p.title, p.case_id, c.number, r.content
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
): Promise<Resolving[]> {
  const versions = new Map(
    (await frozenPages(tx, [...new Set(wanted.map((w) => w.id))])).map((v) => [v.id, v]),
  );
  return wanted.flatMap(({ id, blockId }): Resolving[] => {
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
        newer: null,
        editable: false,
        place: { to: "page", case_id: v.case_id, page_id: v.page_id },
      },
    ];
  });
}

/** Records by their display name now, and the Object they are of: a Party, for an unlinked mention. */
async function records(tx: Tx, ids: string[]): Promise<Resolving[]> {
  const found = await rows<{
    id: string;
    name: string | null;
    object: string;
    object_slug: string;
    project_slug: string | null;
  }>(
    tx,
    sql`SELECT r.id, ${displayNameOf(sql`r.id`, null)} AS name, o.name AS object, o.slug AS object_slug,
               (SELECT pr.slug FROM projects pr WHERE pr.id = o.project_id) AS project_slug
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
    newer: null,
    editable: false,
    place: {
      to: "record",
      object_slug: r.object_slug,
      record_id: r.id,
      project_slug: r.project_slug,
    },
  }));
}

/** Cases by their number, titled as their list titles them. */
async function cases(tx: Tx, ids: string[]): Promise<Resolving[]> {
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
    newer: null,
    editable: false,
    place: { to: "case", case_id: c.id },
  }));
}

/**
 * Transcript segments by their Meeting's title and the moment in it, said by whom: read under the
 * caller's session, so only a Member attendee who reads every Case the Meeting is about finds one
 * (ADR 0018, section 7). A segment left out of the transcript or redacted is not found.
 */
async function transcriptSegments(tx: Tx, ids: string[]): Promise<Resolving[]> {
  const found = await rows<{
    id: string;
    meeting_id: string;
    text: string;
    starts_ms: number;
    speaker_label: string | null;
    title: string;
    case_id: string | null;
  }>(
    tx,
    sql`SELECT s.id, s.meeting_id, s.text, s.starts_ms, s.speaker_label, m.title,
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
    newer: null,
    editable: false,
    moment: { meeting_id: r.meeting_id, starts_ms: r.starts_ms, speaker: r.speaker_label },
    ...(r.case_id === null
      ? {}
      : {
          place: {
            to: "meeting" as const,
            case_id: r.case_id,
            meeting_id: r.meeting_id,
            segment: r.id,
          },
        }),
  }));
}

/** An Evidence item by its Document's name and version or its Form, and the item that replaced it. */
async function evidenceItems(tx: Tx, ids: string[]): Promise<Resolving[]> {
  const found = await rows<{
    id: string;
    case_id: string;
    document_name: string | null;
    version_number: number | null;
    form_name: string | null;
    newer: string | null;
  }>(
    tx,
    sql`SELECT e.id, e.case_id, d.name AS document_name, dv.version_number, f.name AS form_name,
               (SELECT COALESCE(nd.name || ', version ' || ndv.version_number, 'a newer item')
                  FROM evidence n
                  LEFT JOIN document_versions ndv ON ndv.id = n.document_version_id
                  LEFT JOIN documents nd ON nd.id = ndv.document_id
                 WHERE n.supersedes_evidence_id = e.id LIMIT 1) AS newer
          FROM evidence e
          LEFT JOIN document_versions dv ON dv.id = e.document_version_id
          LEFT JOIN documents d ON d.id = dv.document_id
          LEFT JOIN form_responses fr ON fr.id = e.form_response_id
          LEFT JOIN form_versions fv ON fv.id = fr.form_version_id
          LEFT JOIN forms f ON f.id = fv.form_id
         WHERE e.id = ANY(${uuidArray(ids)})`,
  );
  return found.map((r) => ({
    kind: "evidence",
    id: r.id,
    version: null,
    blockId: null,
    label: evidenceLabel(r),
    detail: null,
    text: null,
    caseId: r.case_id,
    newer: r.newer,
    editable: false,
    place: { to: "case", case_id: r.case_id, tab: "evidence", file: r.id },
  }));
}

/** A Comment by its author, its text its newest body; a deleted one is gone. */
async function comments(tx: Tx, ids: string[]): Promise<Resolving[]> {
  const found = await rows<{ id: string; case_id: string | null; author: string; body: string }>(
    tx,
    sql`SELECT c.id, c.case_id, a.display_name AS author,
               COALESCE((SELECT v.body FROM comment_versions v WHERE v.comment_id = c.id
                          ORDER BY v.created_at DESC, v.id DESC LIMIT 1), c.body) AS body
          FROM comments c JOIN actors a ON a.id = c.author_actor_id
         WHERE c.id = ANY(${uuidArray(ids)}) AND c.deleted_at IS NULL`,
  );
  return found.map((r) => ({
    kind: "comment",
    id: r.id,
    version: null,
    blockId: null,
    label: commentLabel(r.author),
    detail: r.body.slice(0, 120),
    text: r.body,
    caseId: r.case_id,
    newer: null,
    editable: true,
    ...(r.case_id === null ? {} : { place: tabOn(r.case_id, "history") }),
  }));
}

/** A history entry by its place in its Case's history; never changed once written. */
async function historyEntries(tx: Tx, ids: string[]): Promise<Resolving[]> {
  const found = await rows<{ id: string; case_id: string; sequence: number; number: number }>(
    tx,
    sql`SELECT h.id, h.case_id, h.sequence, c.number
          FROM case_history h JOIN cases c ON c.id = h.case_id WHERE h.id = ANY(${uuidArray(ids)})`,
  );
  return found.map((r) => ({
    kind: "case_history",
    id: r.id,
    version: null,
    blockId: null,
    label: historyLabel(r.sequence, r.number),
    detail: null,
    text: null,
    caseId: r.case_id,
    newer: null,
    editable: false,
    place: tabOn(r.case_id, "history"),
  }));
}

/**
 * A context item pulled in from another app (ADR 0014, section 7), by its app and title, its text
 * as the reader may read it (none under `title_only` but its linker's), on a Case it is tied to.
 * Unversioned: a refresh can change its words, so an answer compares the text it read.
 */
async function contextItems(tx: Tx, ids: string[]): Promise<Resolving[]> {
  const found = await rows<{
    id: string;
    source: string;
    title: string;
    author_name: string;
    text: string | null;
    case_id: string | null;
  }>(
    tx,
    sql`SELECT ci.id, ci.source, ci.title, ci.author_name,
               CASE WHEN ci.visibility = 'title_only' AND ci.created_by_actor_id IS DISTINCT FROM (SELECT app_actor_id()) THEN NULL ELSE ci.body END AS text,
               (SELECT cl.case_id FROM context_links cl WHERE cl.context_item_id = ci.id AND cl.unlinked_at IS NULL
                   AND cl.case_id IN (SELECT id FROM cases) ORDER BY cl.linked_at, cl.id LIMIT 1) AS case_id
          FROM context_items ci WHERE ci.id = ANY(${uuidArray(ids)})`,
  );
  return found.map((r) => ({
    kind: "context_item",
    id: r.id,
    version: null,
    blockId: null,
    label: `${contextSourceWords[r.source as ContextSource] ?? r.source}: ${r.title}`,
    detail: r.author_name,
    text: r.text,
    caseId: r.case_id,
    newer: null,
    editable: true,
    ...(r.case_id === null ? {} : { place: tabOn(r.case_id, "context") }),
  }));
}

/**
 * Names each place's Project and writes its link: a Case's own Project, else the one a Policy or
 * an Object names, else, for one of the Organization's own, the first Project the reader reads,
 * where every Project lists it.
 */
async function withHrefs(tx: Tx, found: Resolving[]): Promise<ResolvedTarget[]> {
  const caseIds = [...new Set(found.flatMap((r) => (r.place && r.caseId ? [r.caseId] : [])))];
  const slugs = new Map(
    caseIds.length === 0
      ? []
      : (
          await rows<{ id: string; slug: string }>(
            tx,
            sql`SELECT c.id, p.slug FROM cases c JOIN projects p ON p.id = c.project_id WHERE c.id = ANY(${uuidArray(caseIds)})`,
          )
        ).map((c) => [c.id, c.slug]),
  );
  const orgWide = found.some((r) => r.place?.project_slug === null);
  const first = orgWide
    ? ((
        await rows<{ slug: string }>(
          tx,
          sql`SELECT slug FROM projects WHERE archived_at IS NULL ORDER BY created_at, id LIMIT 1`,
        )
      )[0]?.slug ?? null)
    : null;
  return found.map((r) => {
    const slug =
      r.place?.project_slug ?? (r.caseId ? slugs.get(r.caseId) : undefined) ?? first ?? null;
    const { place, ...rest } = r;
    return {
      ...rest,
      href: place && slug ? landingHref({ ...place, project_slug: slug } as Landing) : null,
    };
  });
}

const tabOn = (caseId: string, tab: "history" | "context"): Place => ({
  to: "case",
  case_id: caseId,
  tab,
});

/** Each target the caller can read, by `targetKey`; one they cannot, or that is gone, is absent. */
export async function resolveTargets(
  tx: Tx,
  targets: readonly Pick<CiteTarget, "target_kind" | "target_id" | "target_block_id">[],
): Promise<Map<string, ResolvedTarget>> {
  const ids = (kind: ReferenceTargetKind) => [
    ...new Set(targets.filter((t) => t.target_kind === kind).map((t) => t.target_id)),
  ];
  const found: Resolving[] = [];
  const read: [ReferenceTargetKind, (tx: Tx, ids: string[]) => Promise<Resolving[]>][] = [
    ["policy_version", policyVersions],
    ["document_version", documentVersions],
    ["decision", decisions],
    ["case_requirement", requirements],
    ["record", records],
    ["case", cases],
    ["transcript_segment", transcriptSegments],
    ["evidence", evidenceItems],
    ["comment", comments],
    ["case_history", historyEntries],
    ["context_item", contextItems],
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
    (await withHrefs(tx, found)).map((r) => [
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
  href: r.href,
  // A block of a frozen page is cited whole, by its id.
  quotable: r.kind !== "page_block" && r.text !== null && r.text !== "",
});

/** The most targets the picker lists at once. */
const PICKER_LIMIT = 50;

/** Where a Case's citable rows are read from, kind by kind, each with the text its label is about. */
interface PickerBranch {
  kind: ReferenceTargetKind;
  /** The columns `id`, `block_id`, `haystack` and `ord`, from tables named in `from`. */
  select: SQL;
  from: SQL;
}

const pickerBranches = (caseId: string, projectId: string): PickerBranch[] => [
  {
    kind: "policy_version",
    select: sql`v.id, NULL::text AS block_id, p.name AS haystack, p.name || v.version_number AS ord`,
    from: sql`policy_versions v JOIN policies p ON p.id = v.policy_id
       WHERE (v.id = p.current_version_id AND p.archived_at IS NULL AND (p.project_id IS NULL OR p.project_id = ${projectId}))
          OR v.id IN (SELECT unnest(d.policy_version_ids) FROM decisions d WHERE d.case_id = ${caseId})`,
  },
  {
    kind: "document_version",
    select: sql`v.id, NULL::text, d.name, d.name || v.version_number`,
    from: sql`document_versions v JOIN documents d ON d.id = v.document_id
       WHERE v.status = 'ready'
         AND v.id IN (SELECT e.document_version_id FROM evidence e WHERE e.case_id = ${caseId})`,
  },
  {
    kind: "decision",
    select: sql`d.id, NULL::text, d.outcome || ' ' || d.requirement_name_snapshot, d.id::text`,
    from: sql`decisions d WHERE d.case_id = ${caseId}`,
  },
  {
    kind: "case_requirement",
    select: sql`cr.id, NULL::text, ${requirementName}, cr.id::text`,
    from: sql`case_requirements cr WHERE cr.case_id = ${caseId} AND cr.status <> 'not_applicable'`,
  },
  {
    kind: "page_block",
    select: sql`v.id, h.node->'attrs'->>'id', p.title || ' ' || COALESCE(
        (SELECT string_agg(t #>> '{}', '') FROM jsonb_path_query(h.node, 'lax $.content[*].text') t), ''),
        p.id::text || lpad(v.version_number::text, 10, '0') || lpad(h.n::text, 10, '0')`,
    from: sql`pages p JOIN document_versions v ON v.document_id = p.document_id AND v.source = 'authored' AND v.status = 'ready'
       JOIN page_revisions r ON r.id = v.source_version::uuid
       CROSS JOIN LATERAL jsonb_array_elements(r.content->'content') WITH ORDINALITY AS h(node, n)
       WHERE p.case_id = ${caseId} AND h.node->>'type' = 'heading'`,
  },
  {
    kind: "context_item",
    select: sql`x.id, NULL::text, x.title || ' ' || COALESCE(x.author_name, ''), x.title`,
    from: sql`case_context x
       WHERE x.case_id = ${caseId} AND x.origin = 'context_item' AND x.unlinked_at IS NULL
         AND (x.linked_by <> 'suggestion' OR x.confirmed_at IS NOT NULL)`,
  },
  // A meeting's lines last: a long meeting never pushes the Case's other targets off the list.
  {
    kind: "transcript_segment",
    select: sql`s.id, NULL::text, m.title || ' ' || COALESCE(s.speaker_label, '') || ' ' || s.text,
        s.meeting_id::text || lpad(s.starts_ms::text, 12, '0')`,
    from: sql`meeting_cases mc JOIN transcript_segments s ON s.meeting_id = mc.meeting_id JOIN meetings m ON m.id = s.meeting_id
       WHERE mc.case_id = ${caseId} AND s.excluded_attendee_id IS NULL AND s.redacted_at IS NULL AND s.text <> ''`,
  },
];

/**
 * A Case's citable rows matching every word, in the picker's order, at most `PICKER_LIMIT`: each
 * kind matched in SQL on the columns its label and detail are about and cut at the limit, so a
 * search reads and labels only what it may show (as Attio's record picker ranks on the server).
 */
function pickerCandidates(
  caseId: string,
  projectId: string,
  filter: { q?: string | undefined; kind?: ReferenceTargetKind | undefined },
): SQL {
  const words = (filter.q ?? "").split(/\s+/).filter(Boolean);
  const branches = pickerBranches(caseId, projectId)
    .map((b, rank) => ({ ...b, rank }))
    .filter((b) => !filter.kind || b.kind === filter.kind);
  const union = sql.join(
    branches.map((b) => {
      const matches = words.map((w) => sql` AND t.haystack ILIKE ${containing(w)}`);
      return sql`(SELECT ${b.kind}::text AS kind, ${b.rank}::int AS rank, t.id, t.block_id, t.ord
          FROM (SELECT ${b.select} FROM ${b.from}) AS t(id, block_id, haystack, ord)
         WHERE true${sql.join(matches, sql``)} ORDER BY t.ord, t.id LIMIT ${PICKER_LIMIT})`;
    }),
    sql` UNION ALL `,
  );
  return sql`SELECT kind, id, block_id FROM (${union}) AS c ORDER BY rank, ord, id LIMIT ${PICKER_LIMIT}`;
}

/**
 * What a writer on a Case may cite (docs/client-architecture.md, Pages and references), among what
 * they can read: the current Policy versions of its Project and the Organization and those its
 * Decisions cite, its Evidence versions, its Decisions and Requirements, the headings of its frozen
 * pages, its context items, and the segments of its Meetings' transcripts with words in them
 * (never a gap where an attendee was left out), each matching every word given.
 */
export async function caseTargets(
  tx: Tx,
  caseId: string,
  projectId: string,
  filter: { q?: string | undefined; kind?: ReferenceTargetKind | undefined },
): Promise<ReferenceTarget[]> {
  if (pickerBranches(caseId, projectId).every((b) => filter.kind && b.kind !== filter.kind))
    return [];
  const found = await rows<{ kind: ReferenceTargetKind; id: string; block_id: string | null }>(
    tx,
    pickerCandidates(caseId, projectId, filter),
  );
  const wanted = found.map((t) => ({
    target_kind: t.kind,
    target_id: t.id,
    target_block_id: t.block_id,
  }));
  const resolved = await resolveTargets(tx, wanted);
  return wanted.flatMap((t) => {
    const r = resolved.get(targetKey(t));
    return r ? [asTarget(r)] : [];
  });
}

/** One target with its text, as the picker reads it to choose a quote. */
export function targetWithText(r: ResolvedTarget) {
  return { ...asTarget(r), text: r.text, moment: r.moment ?? null };
}

/** A whole source an answer cites, with the hash of the text the turn read from it. */
export type CitedWhole = Pick<
  CiteTarget,
  "target_kind" | "target_id" | "target_version" | "target_block_id"
> & { hash: string };

interface Stood {
  standing: Standing;
  newer_label: string | null;
  href: string | null;
  moment: { meeting_id: string; starts_ms: number; speaker: string | null } | null;
}

/**
 * Where each source an answer cites stands now, read as the reader by the same reader as every
 * reference (ADR 0013, section 8): gone or unreadable, replaced, edited since, or as cited. Keyed by
 * `targetKey`.
 */
export async function standingsOf(
  tx: Tx,
  cited: readonly CitedWhole[],
): Promise<Map<string, Stood>> {
  const found = await resolveTargets(tx, cited);
  return new Map(
    cited.map((c) => {
      const now = found.get(targetKey(c));
      const stood = standingOf(c, now, sha256Hex);
      // Where it opens, and a transcript line's moment, only while the reader may read it.
      const readable = now && stood.standing !== "unavailable";
      return [
        targetKey(c),
        {
          ...stood,
          href: readable ? now.href : null,
          moment: readable ? (now.moment ?? null) : null,
        },
      ];
    }),
  );
}
