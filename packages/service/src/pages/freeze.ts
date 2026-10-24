import { uuidv7 } from "@ofrecord/db/ids";
import {
  type FreezeFinding,
  freezeFindings,
  type Resolution,
  resolutionOf,
} from "@ofrecord/engine";
import {
  type Finding,
  type PageDoc,
  type PageKind,
  type PlacedReference,
  referencesOf,
  renderPageText,
} from "@ofrecord/schemas";
import type * as contracts from "@ofrecord/schemas/contracts/pages";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { fileKey, recordFile } from "../documents/files.ts";
import {
  ensureDocumentType,
  insertDocument,
  insertVersion,
  loadDocument,
} from "../documents/operations.ts";
import { refused, ServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import {
  loadPage,
  loadRevision,
  pageDetail,
  pageEvent,
  refuseHeldPlace,
  type StoredRevision,
} from "./store.ts";
import { resolveTargets, targetKey } from "./targets.ts";

/**
 * Freeze (ADR 0016, section 5): the server, never the client, decides. The revision the page showed
 * must be the head, every reference in it must resolve for the freezer at the version it cites,
 * every quote must equal the span it cites, and the rendered text's hash must equal the one the
 * page showed. Then its Markdown becomes a ready Version of the page's Document, source `authored`,
 * naming the page and the revision whose hash closes the chain. Never optimistic.
 */

type Input = z.output<typeof contracts.freezePage.input>;

const kindNames: Record<PageKind, string> = {
  minutes: "Minutes",
  determination: "Determination",
  memo: "Memo",
  analysis: "Analysis",
};

/** How each reference of a revision stands for the freezer: found at its version, and its span's hash. */
async function resolutions(
  ctx: OperationContext,
  references: PlacedReference[],
): Promise<Map<string, Resolution>> {
  const found = await resolveTargets(
    ctx.tx,
    references.map((r) => r.attrs),
  );
  return new Map(
    references.map((r): [string, Resolution] => [
      r.attrs.id,
      resolutionOf(r.attrs, found.get(targetKey(r.attrs)), sha256Hex),
    ]),
  );
}

const asFinding = (f: FreezeFinding): Finding => ({
  code: f.code,
  level: "blocking",
  message: f.message,
  referenceIds: [f.reference_id],
  blockIds: [f.block_id],
});

/** Refuses a revision whose references do not all resolve with their quotes, naming each. */
async function requireResolved(ctx: OperationContext, content: PageDoc): Promise<void> {
  const references = referencesOf(content);
  const findings = freezeFindings(
    references.map((r) => ({
      ...r,
      quoteHash: r.attrs.quote === null ? null : sha256Hex(r.attrs.quote),
    })),
    await resolutions(ctx, references),
  );
  if (findings.length === 0) return;
  throw refused(
    {
      code: "references-unresolved",
      message:
        findings.length === 1
          ? (findings[0] as FreezeFinding).message
          : `${findings.length} references need fixing before the page can be frozen.`,
    },
    { report: { findings: findings.map(asFinding), blocking: true } },
  );
}

/** The Version a revision was already frozen into, so freezing it again answers the same. */
const frozenAs = (ctx: OperationContext, documentId: string | null, revisionId: string) =>
  documentId === null
    ? Promise.resolve(undefined)
    : one<{ id: string; version_number: number }>(
        ctx.tx,
        sql`SELECT id, version_number FROM document_versions
             WHERE document_id = ${documentId} AND source = 'authored' AND source_version = ${revisionId}`,
      );

/** Stores the Markdown as a File, its bytes removed again if the transaction rolls back. */
async function storeText(ctx: OperationContext, title: string, text: string): Promise<string> {
  const fileId = uuidv7();
  const key = fileKey(ctx.session.organizationId, fileId);
  const bytes = new TextEncoder().encode(text);
  await ctx.ports.storage.put(key, bytes, "text/markdown");
  ctx.onRollback(() => ctx.ports.storage.delete(key));
  return recordFile(ctx, {
    fileId,
    key,
    sha256: sha256Hex(bytes),
    size: bytes.byteLength,
    contentType: "text/markdown",
    originalName: `${title}.md`,
  });
}

/** The page's Document, made at its first Freeze, of the type asked or the page kind's own. */
async function documentOf(
  ctx: OperationContext,
  page: {
    id: string;
    project_id: string;
    kind: PageKind;
    title: string;
    document_id: string | null;
  },
  slug: string | undefined,
) {
  if (page.document_id !== null) return loadDocument(ctx.tx, page.document_id, true);
  if (slug === undefined)
    await ensureDocumentType(ctx, { slug: page.kind, name: kindNames[page.kind] });
  const document = await insertDocument(ctx, {
    projectId: page.project_id,
    documentTypeSlug: slug ?? page.kind,
    name: page.title,
  });
  await ctx.tx.execute(sql`UPDATE pages SET document_id = ${document.id} WHERE id = ${page.id}`);
  return document;
}

async function freezeRevision(
  ctx: OperationContext,
  page: Awaited<ReturnType<typeof loadPage>>,
  head: StoredRevision,
  slug: string | undefined,
) {
  const text = renderPageText(head.content);
  const fileId = await storeText(ctx, page.title, text);
  const document = await documentOf(ctx, page, slug);
  const version = await insertVersion(ctx, document, {
    fileId,
    originalName: `${page.title}.md`,
    source: "authored",
    sourceItemId: page.id,
    sourceVersion: head.id,
    note: `Revision ${head.number}, chain ${head.hash}`,
    extracted: { text },
  });
  await ctx.tx.execute(sql`UPDATE pages SET ready_to_freeze_at = NULL WHERE id = ${page.id}`);
  // Minutes frozen are minutes sent (ADR 0018, section 8): the meeting's transcript becomes
  // intermediary from then, which retention reads.
  await ctx.tx.execute(
    sql`UPDATE meetings SET minutes_sent_at = coalesce(minutes_sent_at, ${ctx.now})
         WHERE id = (SELECT meeting_id FROM pages WHERE id = ${page.id} AND kind = 'minutes')`,
  );
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "page.frozen",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "page",
    subjectId: page.id,
    detail: { revision_id: head.id, hash: head.hash, document_version_id: version.id },
  });
  ctx.emit([pageEvent(page, "frozen")]);
  return {
    document_id: document.id,
    document_version_id: version.id,
    version_number: version.version_number,
  };
}

export async function freezeHandler(ctx: OperationContext, input: Input) {
  const page = await loadPage(ctx.tx, input, true);
  await refuseHeldPlace(ctx, page);
  if (page.head_revision_id !== input.revision_id)
    throw new ServiceError("conflict", "This page changed since you opened it. Read it again.");
  const head = await loadRevision(ctx.tx, page.id, input.revision_id);
  const already = await frozenAs(ctx, page.document_id, head.id);
  if (already)
    return {
      page: await pageDetail(ctx, input),
      document_id: page.document_id as string,
      document_version_id: already.id,
      version_number: already.version_number,
    };
  await requireResolved(ctx, head.content);
  if (sha256Hex(renderPageText(head.content)) !== input.text_hash)
    throw new ServiceError(
      "conflict",
      "The page's text differs from what you were shown. Read it again.",
    );
  const frozen = await freezeRevision(ctx, page, head, input.document_type_slug);
  return { page: await pageDetail(ctx, input), ...frozen };
}
