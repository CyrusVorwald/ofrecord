import { uuidv7 } from "@ofrecord/db/ids";
import {
  type Author,
  canonical,
  revisionPreimage,
  SOMEONE,
  spansAfter,
  spansOfMerge,
  spansThrough,
} from "@ofrecord/engine";
import {
  type AuthorSpan,
  type BlockNode,
  type Channel,
  type InlineNode,
  type PageDetail,
  type PageDoc,
  type PageRevision,
  type PageRevisionRow,
  type PageRow,
  pageChanges,
  type ReferenceAttrs,
  referencesOf,
  renderPageText,
  withBlockIds,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { isClientChannel } from "../drafts/tiers.ts";
import { invalidFields, notFound, refused } from "../errors.ts";
import type { OutboundEvent } from "../events.ts";
import { sha256Hex } from "../hash.ts";
import { actorNames } from "../members.ts";
import type { OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { pageCitations, requireCitable, writeReferences } from "./references.ts";
import { resolveTargets, targetKey } from "./targets.ts";

/**
 * Pages as the service stores and reads them (ADR 0016, section 4; docs/data-model.md, The
 * workspace and meetings): the page row with its head and its writer's place, its append-only
 * revisions with the hash chain and author spans, and the content as a reader may read it.
 */

/** How long the writer's place holds without a save (DECISIONS.md, ADR 0016 values). */
const WRITER_LAPSE_MS = 10 * 60_000;

interface StoredPage {
  id: string;
  project_id: string;
  case_id: string;
  kind: PageRow["kind"];
  title: string;
  outline_id: string | null;
  head_revision_id: string | null;
  head_number: number | null;
  writer_actor_id: string | null;
  writer_until: Date | null;
  ready_to_freeze_at: Date | null;
  document_id: string | null;
  frozen_version_id: string | null;
  frozen_version_number: number | null;
  frozen_revision_id: string | null;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
  created_by_actor_id: string;
}

export interface StoredRevision {
  id: string;
  page_id: string;
  number: number;
  base_revision_id: string | null;
  restored_from_revision_id: string | null;
  restored_from_number: number | null;
  content: PageDoc;
  text_hash: string;
  previous_hash: string;
  hash: string;
  spans: AuthorSpan[];
  draft_id: string | null;
  frozen_version_number: number | null;
  channel: Channel;
  created_at: Date;
  created_by_actor_id: string;
}

/** The newest Version a page was frozen into, by its number and the revision it froze. */
const frozen = sql`LEFT JOIN LATERAL (
    SELECT v.id, v.version_number, v.source_version FROM document_versions v
     WHERE v.document_id = p.document_id AND v.source = 'authored' ORDER BY v.version_number DESC LIMIT 1) f ON true`;

export const pageSelect = sql`SELECT p.id, p.project_id, p.case_id, p.kind, p.title, p.outline_id, p.head_revision_id, h.number AS head_number,
       p.writer_actor_id, p.writer_until, p.ready_to_freeze_at, p.document_id, f.id AS frozen_version_id, f.version_number AS frozen_version_number,
       f.source_version AS frozen_revision_id, p.archived_at, p.created_at, p.updated_at, p.created_by_actor_id
  FROM pages p LEFT JOIN page_revisions h ON h.id = p.head_revision_id ${frozen}`;

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

/** The writer's place as a reader sees it now: held until a time, or free once it lapsed. */
export const writerNow = (page: Pick<StoredPage, "writer_actor_id" | "writer_until">, now: Date) =>
  page.writer_until !== null && page.writer_until > now ? page.writer_actor_id : null;

export const asPageRow = (p: StoredPage, now: Date): PageRow => {
  const writer = writerNow(p, now);
  return {
    ...p,
    writer_actor_id: writer,
    writer_until: writer === null ? null : iso(p.writer_until),
    ready_to_freeze_at: iso(p.ready_to_freeze_at),
    archived_at: iso(p.archived_at),
    created_at: p.created_at.toISOString(),
    updated_at: p.updated_at.toISOString(),
  };
};

/**
 * The page on the Case the input names, in the Project it names, which the caller reads; locked
 * `FOR UPDATE` first when the caller writes it, so one writer's save waits for another's.
 */
export async function loadPage(
  tx: Tx,
  input: { project_id: string; case_id: string; page_id: string },
  lock = false,
): Promise<StoredPage> {
  if (lock)
    await tx.execute(
      sql`SELECT 1 FROM pages WHERE id = ${input.page_id} AND case_id = ${input.case_id} FOR UPDATE`,
    );
  const page = await one<StoredPage>(
    tx,
    sql`${pageSelect} WHERE p.id = ${input.page_id} AND p.case_id = ${input.case_id} AND p.project_id = ${input.project_id}`,
  );
  if (!page) throw notFound("That page was not found.");
  return page;
}

const revisionColumns = sql`r.id, r.page_id, r.number, r.base_revision_id, r.restored_from_revision_id, rf.number AS restored_from_number,
  r.content, r.text_hash, r.previous_hash, r.hash, r.spans, r.draft_id,
  (SELECT v.version_number FROM document_versions v JOIN pages p ON p.document_id = v.document_id
    WHERE p.id = r.page_id AND v.source = 'authored' AND v.source_version = r.id::text) AS frozen_version_number,
  r.channel, r.created_at, r.created_by_actor_id`;

export const revisionSelect = sql`SELECT ${revisionColumns} FROM page_revisions r LEFT JOIN page_revisions rf ON rf.id = r.restored_from_revision_id`;

export async function loadRevision(tx: Tx, pageId: string, id: string): Promise<StoredRevision> {
  const found = await one<StoredRevision>(
    tx,
    sql`${revisionSelect} WHERE r.id = ${id} AND r.page_id = ${pageId}`,
  );
  if (!found) throw notFound("That revision was not found.");
  return found;
}

export const asRevisionRow = (r: StoredRevision): PageRevisionRow => ({
  id: r.id,
  page_id: r.page_id,
  number: r.number,
  base_revision_id: r.base_revision_id,
  restored_from_revision_id: r.restored_from_revision_id,
  restored_from_number: r.restored_from_number,
  text_hash: r.text_hash,
  previous_hash: r.previous_hash,
  hash: r.hash,
  draft_id: r.draft_id,
  frozen_version_number: r.frozen_version_number,
  channel: r.channel,
  created_at: r.created_at.toISOString(),
  created_by_actor_id: r.created_by_actor_id,
});

// The reader's copy ---------------------------------------------------------------------------------

const mapInline = (doc: PageDoc, fn: (node: InlineNode) => InlineNode): PageDoc => {
  const walk = <N extends BlockNode | { type: string; content?: unknown[] }>(node: N): N => {
    if (node.type === "paragraph" || node.type === "heading") {
      const content = (node.content as InlineNode[] | undefined)?.map(fn);
      return content === undefined ? node : { ...node, content };
    }
    return { ...node, content: (node.content as N[]).map(walk) };
  };
  return { type: "doc", content: doc.content.map(walk) };
};

/**
 * The content as the reader may read it (ADR 0016, section 2): a reference whose target they
 * cannot read keeps its place and id, but not its label or quote, and is marked unavailable.
 */
async function readerCopy(tx: Tx, doc: PageDoc): Promise<PageDoc> {
  const refs = referencesOf(doc).map((r) => r.attrs);
  if (refs.length === 0) return doc;
  const readable = await resolveTargets(tx, refs);
  return mapInline(doc, (node) => {
    if (node.type !== "reference") return node;
    const { href: _stored, ...attrs } = node.attrs;
    const found = readable.get(targetKey(attrs));
    // Its link is where it opens for this reader now, as every citation's is (`landingHref`).
    if (found)
      return { type: "reference", attrs: found.href ? { ...attrs, href: found.href } : attrs };
    const hidden: ReferenceAttrs = {
      ...attrs,
      quote: null,
      label: "Source unavailable",
      unavailable: true,
    };
    return { type: "reference", attrs: hidden };
  });
}

/** One revision as a reader reads it, with what it changed from the revision before it. */
export async function revisionFor(tx: Tx, r: StoredRevision): Promise<PageRevision> {
  const before =
    r.number === 1
      ? null
      : await one<{ content: PageDoc }>(
          tx,
          sql`SELECT content FROM page_revisions WHERE page_id = ${r.page_id} AND number = ${r.number - 1}`,
        );
  const content = await readerCopy(tx, r.content);
  return {
    ...asRevisionRow(r),
    content,
    spans: r.spans,
    changes: pageChanges(before ? await readerCopy(tx, before.content) : null, content),
  };
}

/** The suggestions waiting for the reader on a page they write: their own open Drafts of it. */
async function suggestionsFor(ctx: Pick<OperationContext, "tx" | "actor">, pageId: string) {
  const drafts = await rows<{
    id: string;
    created_by_actor_id: string;
    input: { base_revision_id: string; content: PageDoc };
    created_at: Date;
  }>(
    ctx.tx,
    sql`SELECT id, created_by_actor_id, COALESCE(amended_input, input) AS input, created_at FROM drafts
         WHERE owner_actor_id = ${ctx.actor.id} AND status = 'open' AND operation = 'save-page-revision'
           AND input->>'page_id' = ${pageId} ORDER BY created_at, id`,
  );
  // In turn: a transaction's one client runs one statement at a time (exploratory F2).
  const out = [];
  for (const d of drafts) {
    const base = await one<{ content: PageDoc }>(
      ctx.tx,
      sql`SELECT content FROM page_revisions WHERE id = ${d.input.base_revision_id}`,
    );
    const content = await readerCopy(ctx.tx, d.input.content);
    out.push({
      draft_id: d.id,
      suggested_by_actor_id: d.created_by_actor_id,
      base_revision_id: d.input.base_revision_id,
      created_at: d.created_at.toISOString(),
      content,
      changes: pageChanges(base ? await readerCopy(ctx.tx, base.content) : null, content),
    });
  }
  return out;
}

/** A page in full, as `get-page` answers it. */
export async function pageDetail(
  ctx: Pick<OperationContext, "tx" | "actor" | "now">,
  input: { project_id: string; case_id: string; page_id: string },
): Promise<PageDetail> {
  const page = await loadPage(ctx.tx, input);
  const head = page.head_revision_id
    ? await loadRevision(ctx.tx, page.id, page.head_revision_id)
    : null;
  return {
    ...asPageRow(page, ctx.now),
    head: head ? await revisionFor(ctx.tx, head) : null,
    suggestions: await suggestionsFor(ctx, page.id),
  };
}

// Writing ------------------------------------------------------------------------------------------

/**
 * Content as the server keeps it: every block with an id, none repeated, and every reference the
 * reader's copy withheld put back from the revision it was edited from. A reference the writer adds
 * or changes must be one they can read, at the version it names.
 */
export async function contentToKeep(
  tx: Tx,
  content: PageDoc,
  base: PageDoc | null,
  field = "content",
): Promise<PageDoc> {
  const { doc, repeated } = withBlockIds(content, uuidv7);
  if (repeated.length > 0)
    throw invalidFields([
      { path: [field], message: "Each block of a page needs an id of its own." },
    ]);
  const kept = new Map((base ? referencesOf(base) : []).map((r) => [r.attrs.id, r.attrs]));
  const withheld = referencesOf(doc).filter((r) => r.attrs.unavailable);
  if (withheld.some((r) => !kept.has(r.attrs.id)))
    throw invalidFields([{ path: [field], message: "That reference was not found on the page." }]);
  // A reference's link is the reader's, worked out as each reads it (`readerCopy`), never kept.
  const restored = mapInline(doc, (node) => {
    if (node.type !== "reference") return node;
    if (node.attrs.unavailable)
      return { type: "reference", attrs: kept.get(node.attrs.id) as ReferenceAttrs };
    const { href: _link, ...attrs } = node.attrs;
    return { type: "reference", attrs };
  });
  const added = referencesOf(restored)
    .map((r) => r.attrs)
    .filter((a) => canonical(kept.get(a.id) ?? null) !== canonical(a));
  await requireCitable(tx, added, field);
  return restored;
}

/**
 * Who drafted a sent Draft: a model, in OfRecord's assistant or in an MCP or REST client, writes
 * for its Member as `assistant` (ADR 0013, section 3; ADR 0016, section 4), and a suggestion is its
 * suggester's own words. Which client wrote it stays on record through the revision's `draft_id`.
 */
function drafterOf(draftedVia: string, createdBy: string): Author {
  const byModel = draftedVia === "assistant" || isClientChannel(draftedVia);
  return { by: byModel ? "assistant" : "person", actor_id: createdBy };
}

/** Who writes a revision: the caller, or, for a sent Draft, whoever drafted it (`drafterOf`). */
export async function authorOf(ctx: OperationContext): Promise<Author> {
  if (ctx.draft) {
    const draft = await one<{ created_by_actor_id: string }>(
      ctx.tx,
      sql`SELECT created_by_actor_id FROM drafts WHERE id = ${ctx.draft.id}`,
    );
    return drafterOf(ctx.draft.drafted_via, draft?.created_by_actor_id ?? ctx.actor.id);
  }
  return { by: ctx.actor.kind === "agent" ? "agent" : "person", actor_id: ctx.actor.id };
}

/**
 * Who wrote what in a sent Draft's save (ADR 0016, section 4), never one author for the lot: the
 * Draft as it was made is its drafter's (the suggester, or the assistant), what its owner changed
 * before sending is theirs, both from the revision it was made against; merged onto the head, each
 * block keeps the spans of the side it came from (`spansOfMerge`).
 */
export async function draftedSpans(
  ctx: OperationContext,
  baseRevisionId: string,
  head: StoredRevision | null,
  sent: PageDoc,
  merged: PageDoc,
): Promise<AuthorSpan[] | undefined> {
  if (!ctx.draft) return undefined;
  const row = await one<{
    created_by_actor_id: string;
    input: { page_id: string; content: PageDoc };
  }>(ctx.tx, sql`SELECT created_by_actor_id, input FROM drafts WHERE id = ${ctx.draft.id}`);
  if (!row) return undefined;
  const base = await loadRevision(ctx.tx, row.input.page_id, baseRevisionId);
  const drafter = drafterOf(ctx.draft.drafted_via, row.created_by_actor_id);
  const owner: Author = { by: "person", actor_id: ctx.actor.id };
  const theirs = spansThrough({ doc: base.content, spans: base.spans }, [
    { doc: row.input.content, author: drafter },
    { doc: sent, author: owner },
  ]);
  return spansOfMerge({
    head: head ? { doc: head.content, spans: head.spans } : null,
    theirs,
    merged,
    author: owner,
  });
}

/**
 * Appends a revision after `head` (none for a page's first): its author spans worked out from the
 * head, its text's hash, the chain's hash, and its references, in this transaction. Answers its id.
 */
export async function appendRevision(
  ctx: OperationContext,
  page: Pick<StoredPage, "id" | "project_id" | "case_id">,
  head: StoredRevision | null,
  revision: {
    content: PageDoc;
    author: Author;
    baseRevisionId: string | null;
    restoredFromRevisionId?: string;
    draftId?: string;
    /** Spans worked out already, as a sent Draft's are (`draftedSpans`); else from the head. */
    spans?: AuthorSpan[] | undefined;
  },
): Promise<string> {
  const id = uuidv7();
  const spans =
    revision.spans ??
    spansAfter(
      head ? { doc: head.content, spans: head.spans } : null,
      revision.content,
      revision.author,
    );
  const textHash = sha256Hex(renderPageText(revision.content));
  const previousHash = head?.hash ?? "";
  const hash = sha256Hex(revisionPreimage(previousHash, textHash, spans));
  await ctx.tx.execute(
    sql`INSERT INTO page_revisions (id, organization_id, project_id, case_id, page_id, number, base_revision_id, restored_from_revision_id,
          content, text_hash, previous_hash, hash, spans, draft_id, channel, created_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${page.project_id}, ${page.case_id}, ${page.id}, ${(head?.number ?? 0) + 1},
          ${revision.baseRevisionId}, ${revision.restoredFromRevisionId ?? null}, ${jsonb(revision.content)}, ${textHash}, ${previousHash},
          ${hash}, ${jsonb(spans)}, ${revision.draftId ?? null}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})`,
  );
  await writeReferences(
    { tx: ctx.tx, organizationId: ctx.session.organizationId, now: ctx.now },
    { kind: "page_revision", id, projectId: page.project_id, caseId: page.case_id, recordId: null },
    pageCitations(revision.content),
  );
  return id;
}

/** Moves the page's head to a revision and gives its writer's place to the caller for ten minutes. */
export async function moveHead(
  ctx: OperationContext,
  pageId: string,
  set: { headRevisionId?: string; title?: string | undefined },
): Promise<void> {
  const until = new Date(ctx.now.getTime() + WRITER_LAPSE_MS);
  await ctx.tx.execute(
    sql`UPDATE pages SET writer_actor_id = ${ctx.actor.id}, writer_until = ${until},
          head_revision_id = COALESCE(${set.headRevisionId ?? null}::uuid, head_revision_id),
          title = COALESCE(${set.title ?? null}, title)
        WHERE id = ${pageId}`,
  );
}

export const sameContent = (a: PageDoc, b: PageDoc) => canonical(a) === canonical(b);

/** What a page's open views and the case's pages list read again. */
export const pageEvent = (
  page: { id: string; project_id: string; case_id: string },
  change: "created" | "saved" | "writer" | "frozen" | "restored" | "suggested",
): OutboundEvent => ({
  type: "page.changed",
  subjectId: page.id,
  projectId: page.project_id,
  caseId: page.case_id,
  payload: { page_id: page.id, change },
});

/** Refuses the caller while someone else holds the writer's place, naming them. */
export async function refuseHeldPlace(
  ctx: OperationContext,
  page: { writer_actor_id: string | null; writer_until: Date | null },
): Promise<void> {
  const writer = writerNow(page, ctx.now);
  if (writer === null || writer === ctx.actor.id) return;
  const name = (await actorNames(ctx.tx, [writer]))[writer] ?? SOMEONE;
  throw refused({
    code: "page-writer-held",
    message: `${name} is editing this page. Suggest your change instead.`,
  });
}
