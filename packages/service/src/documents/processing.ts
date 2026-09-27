import { uuidv7 } from "@ofrecord/db/ids";
import type { ExtractedText } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { currentEvidence } from "../cases/rows.ts";
import { emitEvents } from "../events.ts";
import { defineJobKind } from "../jobs/define.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { staleEvent } from "./source-check.ts";

/**
 * Processing a Version (docs/documents.md, Processing): a Version is `processed` once its content
 * type is accepted and the job is enqueued, and `ready` when the job has extracted its text, or
 * `failed` when the job ran out of attempts.
 */
export const PROCESS_VERSION_JOB = "process-document-version";
/** What a Version that could not be processed says, on the Version and to its uploader. */
export const PROCESSING_FAILED_REASON =
  "The file could not be processed. Add it again as a new version.";

/** Marks a Version that could not be processed as failed, once; answers whether it did. */
export async function failDocumentVersion(
  ctx: OperationContext,
  versionId: string,
  reason = PROCESSING_FAILED_REASON,
): Promise<boolean> {
  const failed = await rows<{ id: string; document_id: string; project_id: string | null }>(
    ctx.tx,
    sql`UPDATE document_versions SET status = 'failed', failure_reason = ${reason}
         WHERE id = ${versionId} AND status IN ('received', 'processed')
        RETURNING id, document_id, project_id`,
  );
  const version = failed[0];
  if (!version) return false;
  await emitEvents(ctx.tx, scopeOf(ctx), [
    {
      type: "document_version.failed",
      subjectId: version.id,
      projectId: version.project_id,
      payload: {
        document_version_id: version.id,
        document_id: version.document_id,
        reason,
      },
    },
  ]);
  return true;
}

/**
 * The processing job (docs/documents.md, Processing): extracts the Version's text into a `text`
 * Rendition when the format has text, marks it ready, and moves the Document's current Version to
 * it only when it is newer than the current one, so a slow job for an older Version never moves the
 * pointer back. When the pointer moves, every Evidence item on an open Case still bound to an
 * earlier Version is stale, and each gets a `document_version.stale` event. A format without text
 * leaves the Version ready with no Rendition. A retryable failure throws, and the job runs again.
 * `extracted` is the text already taken from the Version's bytes outside the transaction, as the
 * emailed upload does before it takes the Case lock; the bytes are then not read again here.
 */
export async function processDocumentVersion(
  ctx: OperationContext,
  versionId: string,
  extracted?: ExtractedText,
): Promise<"ready" | "skipped"> {
  // Read without a lock: extraction can be slow, and a command binding this Version holds its Case
  // lock while it reads the Version, so it must find it `processed` at once and refuse, not wait.
  const version = await one<{
    id: string;
    status: string;
    document_id: string;
    project_id: string | null;
    version_number: number;
    storage_key: string;
    content_type: string;
  }>(
    ctx.tx,
    sql`SELECT v.id, v.status, v.document_id, v.project_id, v.version_number, f.storage_key, f.content_type
          FROM document_versions v JOIN files f ON f.id = v.file_id
         WHERE v.id = ${versionId}`,
  );
  if (version?.status !== "processed") return "skipped";
  const text = extracted ?? (await extractVersionText(ctx, version));
  // Then the Version, then its Document, the order every writer of both takes. Another run may
  // have finished or failed the Version meanwhile.
  const locked = await one<{ status: string }>(
    ctx.tx,
    sql`SELECT status FROM document_versions WHERE id = ${version.id} FOR UPDATE`,
  );
  if (locked?.status !== "processed") return "skipped";
  if ("text" in text) {
    await ctx.tx.execute(
      sql`INSERT INTO renditions (id, organization_id, project_id, document_version_id, kind, content, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${version.project_id}, ${version.id}, 'text', ${text.text}, ${ctx.actor.id})
          ON CONFLICT (document_version_id, kind) DO NOTHING`,
    );
  }
  const current = await one<{ current_version_id: string | null }>(
    ctx.tx,
    sql`SELECT current_version_id FROM documents WHERE id = ${version.document_id} FOR UPDATE`,
  );
  // `ready_at` is read once the Document is locked, since a package holds a share lock on the
  // Documents its Evidence names: a Version made ready after a package was read is never ready by
  // that package's `as_of`.
  const readyAt = ctx.clock.now();
  await ctx.tx.execute(
    sql`UPDATE document_versions SET status = 'ready', ready_at = ${readyAt} WHERE id = ${version.id}`,
  );
  const currentNumber = current?.current_version_id
    ? (
        await one<{ version_number: number }>(
          ctx.tx,
          sql`SELECT version_number FROM document_versions WHERE id = ${current.current_version_id}`,
        )
      )?.version_number
    : undefined;
  const advanced = currentNumber === undefined || version.version_number > currentNumber;
  if (advanced) {
    await ctx.tx.execute(
      sql`UPDATE documents SET current_version_id = ${version.id} WHERE id = ${version.document_id}`,
    );
  }
  const stale = advanced
    ? await rows<{ id: string; case_id: string; project_id: string; document_version_id: string }>(
        ctx.tx,
        sql`SELECT e.id, e.case_id, c.project_id, e.document_version_id
              FROM evidence e
              JOIN document_versions bound ON bound.id = e.document_version_id
              JOIN cases c ON c.id = e.case_id
             WHERE bound.document_id = ${version.document_id}
               AND bound.version_number < ${version.version_number}
               AND c.final_state IS NULL
               AND ${currentEvidence}
             ORDER BY e.id`,
      )
    : [];
  await emitEvents(ctx.tx, { ...scopeOf(ctx), now: readyAt }, [
    {
      type: "document_version.ready",
      subjectId: version.id,
      projectId: version.project_id,
      payload: { document_version_id: version.id, document_id: version.document_id },
    },
    ...stale.map((e) => staleEvent(e, version.document_id, version.id, "newer_version")),
  ]);
  return "ready";
}

/** Reads a Version's stored bytes and extracts their text. */
async function extractVersionText(
  ctx: OperationContext,
  version: { storage_key: string; content_type: string },
): Promise<ExtractedText> {
  const body = await ctx.ports.storage.read(version.storage_key);
  if (!body) throw new Error("The version's bytes are not in storage.");
  return ctx.ports.documentProcessing.extractText({ body, contentType: version.content_type });
}

/**
 * Processing a confirmed Version (docs/documents.md, Processing). A Version that could not be
 * processed is failed, so it is never left half done, and its uploader is told.
 */
export const processVersion = defineJobKind({
  name: PROCESS_VERSION_JOB,
  payload: z.object({ document_version_id: z.string(), document_id: z.string().optional() }),
  key: (p) => `${PROCESS_VERSION_JOB}:${p.document_version_id}`,
  maxAttempts: 5,
  leaseSeconds: 600,
  async handler(ctx, job) {
    await processDocumentVersion(ctx, job.payload.document_version_id);
  },
  async onFailed(ctx, job) {
    await failDocumentVersion(ctx, job.payload.document_version_id);
  },
  async failure(ctx, job) {
    const version = await one<{
      created_by_actor_id: string;
      project_id: string | null;
      name: string;
    }>(
      ctx.tx,
      sql`SELECT v.created_by_actor_id, v.project_id, d.name FROM document_versions v JOIN documents d ON d.id = v.document_id
           WHERE v.id = ${job.payload.document_version_id}`,
    );
    if (!version) return null;
    return {
      title: `Processing failed: ${version.name}`,
      what: `process ${version.name}`,
      ownerActorId: version.created_by_actor_id,
      projectId: version.project_id,
    };
  },
});
