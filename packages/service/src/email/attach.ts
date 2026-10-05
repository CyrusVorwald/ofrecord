import { refusals } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { checkMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { caseCommands, runCaseCommand } from "../cases/command.ts";
import {
  checkFileSize,
  fileTooLarge,
  readStoredFile,
  reservePendingUpload,
  UNKNOWN_CONTENT_TYPE,
} from "../documents/files.ts";
import { refused } from "../errors.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { runAs } from "../registry/execute.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";

/**
 * Attaching a file from the emailed page (docs/api-surface.md, Emailed pages): the link's recipient
 * adds a document the Requirement asks for, and it is bound toward that Requirement as Evidence on
 * channel `email`. The link authorizes it and stays unused, so the same page can then record the
 * decision. It is a service method, not a registry operation, since a link authorizes nothing else
 * through the registry but `decide`.
 *
 * Two transactions with the upload and the parsing between them, so no transaction stays open while
 * bytes arrive and the Case is never locked while a file is read: the first checks the link, the
 * permission, and that the Requirement asks for the type, and reserves an upload row; the bytes are
 * stored, read back, hashed, and their text extracted; the second checks the link again under the
 * Case lock and runs `add-evidence` with the upload, which adds it by the rule every channel uses
 * (cases/command.ts, `mapUploadedEvidence`). If anything after the reservation fails, the stored
 * bytes are deleted and the unconfirmed row is left for the worker's sweep.
 */
export const EMAIL_UPLOAD_MAX_BYTES = 32 * 1024 * 1024;
const EMAIL_ATTACH_OPERATION = "email-attach-evidence";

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

/** Refuses a type the Requirement does not name, before any bytes are stored. */
async function requireType(ctx: OperationContext, spec: Requirement | undefined, slug: string) {
  if (spec?.requires?.documents?.some((e) => e.type === slug)) return;
  const type = await one<{ name: string }>(
    ctx.tx,
    sql`SELECT name FROM document_types WHERE slug = ${slug}`,
  );
  throw refused(refusals.typeNotNeeded(spec?.name ?? "This requirement", type?.name));
}

/** The body as it is stored, refused once it passes the limit. */
function capped(body: ReadableStream<Uint8Array>, max: number): ReadableStream<Uint8Array> {
  let length = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        length += chunk.byteLength;
        if (length > max) controller.error(fileTooLarge(max));
        else controller.enqueue(chunk);
      },
    }),
  );
}

/** The link a post from the emailed page acts under, checked and left unused, on channel email. */
export const checkEmailLink = (
  ctx: OperationContext,
  executor: ServiceDeps,
  link: ResolvedLink,
  signedInAs: string | undefined,
) =>
  checkMagicLink(ctx.tx, scopeOf(ctx), {
    linkId: link.id,
    signedInAs,
    caseId: link.caseId,
    requirementId: link.requirementId,
    defaults: executor.defaults,
    channel: "email",
  });

export async function emailAttachEvidence(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: EmailAttachInput,
): Promise<EmailAttached> {
  const { file } = input;
  checkFileSize(file.sizeBytes, EMAIL_UPLOAD_MAX_BYTES);
  const contentType = file.contentType.trim() || UNKNOWN_CONTENT_TYPE;
  const slug = input.documentTypeSlug;
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  const check = (ctx: OperationContext) => checkEmailLink(ctx, executor, link, input.signedInAs);

  const reserved = await runAs(executor, caller, EMAIL_ATTACH_OPERATION, async (ctx) => {
    const checked = await check(ctx);
    ctx.require("project.write", link.projectId);
    await requireType(ctx, checked.spec, slug);
    return reservePendingUpload(ctx, {
      documentId: null,
      projectId: link.projectId,
      contentType,
      sizeBytes: file.sizeBytes,
    });
  });

  const storage = executor.ports.storage;
  let stored: Awaited<ReturnType<typeof readStoredFile>>;
  try {
    await storage.put(reserved.key, capped(file.body, EMAIL_UPLOAD_MAX_BYTES), contentType);
    stored = await readStoredFile(executor.ports, reserved.key, contentType);
  } catch (error) {
    await storage.delete(reserved.key).catch(() => {});
    throw error;
  }

  return runAs(executor, caller, EMAIL_ATTACH_OPERATION, async (ctx) => {
    ctx.onRollback(() => storage.delete(reserved.key));
    await check(ctx);
    const answer = await runCaseCommand(ctx, caseCommands["add-evidence"], {
      projectId: link.projectId,
      caseId: link.caseId,
      body: {
        kind: "document",
        requirement_id: link.requirementId,
        file_id: reserved.id,
        document_type_slug: slug,
        original_name: file.originalName || "file",
        ...(input.name ? { name: input.name } : {}),
      },
      prepared: stored,
    });
    const added =
      "history_id" in answer
        ? answer.evidence.find((e) => e.history_id === answer.history_id)
        : null;
    if (!added?.document_id || !added.document_version_id || !added.document_name) {
      throw new Error("The added file is not on the case.");
    }
    return {
      documentId: added.document_id,
      documentVersionId: added.document_version_id,
      evidenceId: added.id,
      name: added.document_name,
    };
  });
}
