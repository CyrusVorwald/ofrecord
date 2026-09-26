import type { ExtractedText } from "@ofrecord/ports";
import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { checkMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { runCaseCommand } from "../cases/command.ts";
import {
  confirmPendingUpload,
  insertDocument,
  insertVersion,
  loadDocument,
  processDocumentVersion,
  recordFile,
  reservePendingUpload,
  sha256Of,
  UPLOAD_ROW_GRACE_SECONDS,
  UPLOAD_TTL_SECONDS,
} from "../documents/index.ts";
import { invalid, refused, ServiceError } from "../errors.ts";
import type { CallerContext, OperationContext } from "../registry/definition.ts";
import { type Executor, runAs } from "../registry/execute.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";

/**
 * Attaching a file from the emailed page (docs/api-surface.md, Emailed pages): the link's recipient
 * adds a document the Requirement asks for, and it is bound toward that Requirement as Evidence on
 * channel `email`. The link authorizes it and stays unused, so the same page can then record the
 * decision. It is a service method, not a registry operation, since a link authorizes nothing else
 * through the registry but `decide`.
 *
 * Two transactions with the upload and the parsing between them, so no transaction stays open while
 * bytes arrive and the Case is never locked while a file is read: the first checks the link and the
 * permission and reserves an upload row; the bytes are stored, read back, hashed, and their text
 * extracted; the second checks the link again under the Case lock, confirms the row, records the
 * File and the Version, makes it ready with the text already extracted, and runs `add-evidence`. If
 * anything after the reservation fails, the stored bytes are deleted and the unconfirmed row is
 * left for the worker's sweep.
 *
 * Which Document the file joins (docs/documents.md, Versions on Cases): the first entry of the
 * Requirement for that type still short of its minimum gets a new Document. When every entry of the
 * type is met, the file is a new Version of the Document already bound in that entry's role, so
 * `add-evidence` supersedes the earlier binding and the impact policy applies to Decisions that
 * cited it; the Document keeps its name.
 */
export const EMAIL_UPLOAD_MAX_BYTES = 32 * 1024 * 1024;
export const EMAIL_ATTACH_OPERATION = "email-attach-evidence";

/** The size limit as the page says it: "32 MB". */
const emailUploadLimitText = `${Math.floor(EMAIL_UPLOAD_MAX_BYTES / (1024 * 1024))} MB`;

/** A file over the limit; `details.too_large` lets the page answer 413. */
const tooLarge = () =>
  new ServiceError("invalid", `The file is larger than ${emailUploadLimitText}.`, {
    too_large: true,
  });

export interface EmailAttachInput {
  /** The Actor of a signed-in session on the same browser, if any, for the sign-in rule. */
  signedInAs?: string;
  file: {
    body: ReadableStream<Uint8Array>;
    contentType: string;
    sizeBytes: number;
    originalName: string;
  };
  documentTypeSlug: string;
  /** The Document's name; the file's name when absent. Ignored for a newer Version. */
  name?: string;
}

export interface EmailAttached {
  documentId: string;
  documentVersionId: string;
  evidenceId: string;
  /** The Document's name, for the page's notice. */
  name: string;
}

type Entry = NonNullable<NonNullable<Requirement["requires"]>["documents"]>[number];

/** The Requirement's entries for this document type, or the refusal naming both. */
async function entriesFor(
  ctx: OperationContext,
  spec: Requirement | undefined,
  slug: string,
): Promise<Entry[]> {
  const entries = spec?.requires?.documents?.filter((e) => e.type === slug) ?? [];
  if (entries.length) return entries;
  const type = await one<{ name: string }>(
    ctx.tx,
    sql`SELECT name FROM document_types WHERE slug = ${slug}`,
  );
  throw refused({
    code: "type-not-needed",
    message: `${spec?.name ?? "This requirement"} does not ask for ${type?.name ?? "that kind of document"}.`,
  });
}

/** Where the file goes: a new Document in a role, or a new Version of a bound Document. */
type Target = { role: string | undefined; documentId: string | null };

/**
 * The first entry of the type still short of its minimum, counted over the current Evidence toward
 * the Requirement as the engine counts it; when none is short, the Document bound in the first
 * entry's role, most recent first.
 */
async function targetFor(
  ctx: OperationContext,
  link: ResolvedLink,
  entries: Entry[],
  slug: string,
): Promise<Target> {
  const bound = await rows<{ document_id: string; role: string | null; archived: boolean }>(
    ctx.tx,
    sql`SELECT d.id AS document_id, e.role, d.archived_at IS NOT NULL AS archived
          FROM evidence e
          JOIN case_requirements cr ON cr.id = e.case_requirement_id
          JOIN document_versions v ON v.id = e.document_version_id
          JOIN documents d ON d.id = v.document_id
         WHERE e.case_id = ${link.caseId} AND cr.requirement_id = ${link.requirementId}
           AND e.kind = 'document' AND d.document_type_slug = ${slug}
           AND NOT EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id)
         ORDER BY e.id DESC`,
  );
  const matching = (entry: Entry) =>
    bound.filter((b) => entry.role === undefined || b.role === entry.role);
  const short = entries.find((entry) => matching(entry).length < (entry.min ?? 1));
  if (short) return { role: short.role, documentId: null };
  const first = entries[0] as Entry;
  const existing = matching(first).find((b) => !b.archived);
  if (!existing) return { role: first.role, documentId: null };
  // The earlier binding's own role, so the new one supersedes it even when the entry names none.
  return { role: existing.role ?? undefined, documentId: existing.document_id };
}

/** The body as it is stored, refused once it passes the limit. */
function capped(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  let length = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        length += chunk.byteLength;
        if (length > max) controller.error(tooLarge());
        else controller.enqueue(chunk);
      },
    }),
  );
}

/**
 * The stored bytes read back, hashed, and their text extracted, all outside any transaction, so
 * a large or slow file holds no lock.
 */
async function readStored(
  executor: Omit<Executor, "registry">,
  key: string,
  contentType: string,
): Promise<{ sha256: string; size: number; extracted: ExtractedText }> {
  const { storage, documentProcessing } = executor.ports;
  const forHash = await storage.read(key);
  if (!forHash) throw new Error("The uploaded bytes are not in storage.");
  const { sha256, size } = await sha256Of(forHash);
  const forText = await storage.read(key);
  if (!forText) throw new Error("The uploaded bytes are not in storage.");
  const extracted = await documentProcessing.extractText({ body: forText, contentType });
  return { sha256, size, extracted };
}

export async function emailAttachEvidence(
  executor: Omit<Executor, "registry">,
  link: ResolvedLink,
  input: EmailAttachInput,
): Promise<EmailAttached> {
  const { file } = input;
  if (file.sizeBytes <= 0) throw invalid("The file is empty.");
  if (file.sizeBytes > EMAIL_UPLOAD_MAX_BYTES) throw tooLarge();
  const originalName = file.originalName.trim() || "file";
  const contentType = file.contentType.trim() || "application/octet-stream";
  const name = input.name?.trim() || originalName;
  const slug = input.documentTypeSlug;
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  const check = (ctx: OperationContext) =>
    checkMagicLink(ctx.tx, scopeOf(ctx), {
      linkId: link.id,
      signedInAs: input.signedInAs,
      caseId: link.caseId,
      requirementId: link.requirementId,
      defaults: executor.defaults,
      channel: "email",
    });

  const reserved = await runAs(executor, caller, EMAIL_ATTACH_OPERATION, async (ctx) => {
    const checked = await check(ctx);
    ctx.require("project.write", link.projectId);
    await entriesFor(ctx, checked.spec, slug);
    return reservePendingUpload(ctx, {
      documentId: null,
      projectId: link.projectId,
      contentType,
      sizeBytes: file.sizeBytes,
      expiresAt: new Date(
        ctx.now.getTime() + (UPLOAD_TTL_SECONDS + UPLOAD_ROW_GRACE_SECONDS) * 1000,
      ),
    });
  });

  const storage = executor.ports.storage;
  let stored: Awaited<ReturnType<typeof readStored>>;
  try {
    await storage.put(reserved.key, capped(file.body, EMAIL_UPLOAD_MAX_BYTES), contentType);
    stored = await readStored(executor, reserved.key, contentType);
  } catch (error) {
    await storage.delete(reserved.key).catch(() => {});
    throw error;
  }

  return runAs(executor, caller, EMAIL_ATTACH_OPERATION, async (ctx) => {
    ctx.onRollback(() => storage.delete(reserved.key));
    const checked = await check(ctx);
    const entries = await entriesFor(ctx, checked.spec, slug);
    const target = await targetFor(ctx, link, entries, slug);
    const { key } = await confirmPendingUpload(ctx, { fileId: reserved.id, documentId: null });
    const document = target.documentId
      ? await loadDocument(ctx.tx, target.documentId)
      : await insertDocument(ctx, { projectId: link.projectId, documentTypeSlug: slug, name });
    const fileId = await recordFile(ctx, {
      fileId: reserved.id,
      key,
      sha256: stored.sha256,
      size: stored.size,
      contentType,
      originalName,
    });
    const version = await insertVersion(ctx, document, { fileId, source: "upload" });
    // Ready now, so it can be bound; the job enqueued for it finds it ready and does nothing.
    await processDocumentVersion(ctx, version.id, stored.extracted);
    await runCaseCommand(ctx, {
      projectId: link.projectId,
      caseId: link.caseId,
      command: "add-evidence",
      body: {
        kind: "document",
        document_version_id: version.id,
        requirement_id: link.requirementId,
        ...(target.role ? { role: target.role } : {}),
      },
    });
    const evidence = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM evidence WHERE case_id = ${link.caseId} AND document_version_id = ${version.id} ORDER BY id DESC LIMIT 1`,
    );
    if (!evidence) throw new Error("The attached file is not on the case.");
    return {
      documentId: document.id,
      documentVersionId: version.id,
      evidenceId: evidence.id,
      name: document.name,
    };
  });
}
