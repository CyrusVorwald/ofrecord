import { refusals } from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { EMAIL_UPLOAD_MAX_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import { checkMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { caseCommands, runCaseCommand } from "../cases/command.ts";
import { checksCeilingInForce } from "../checks/ceiling.ts";
import { planRuns } from "../checks/inputs.ts";
import { runPlanned } from "../checks/operations.ts";
import {
  checkFileSize,
  putAndReadBack,
  reservePendingUpload,
  UNKNOWN_CONTENT_TYPE,
} from "../documents/files.ts";
import { cleanError, refused } from "../errors.ts";
import { refuseArchived } from "../projects.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { runAs } from "../registry/execute.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";

/**
 * Adding a file from the emailed page (docs/api-surface.md, Emailed pages): the link's recipient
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
 * bytes are deleted and the unconfirmed row is left for the worker's sweep. Once the file is added,
 * the Checks on its type run over the text extracted before the lock (docs/assisted-submission.md,
 * Where Checks run); with Checks off none run, and a failure is logged while the file stays added.
 */
const EMAIL_ADD_EVIDENCE_OPERATION = "email-add-evidence";

export interface EmailEvidenceInput {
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

interface EmailAdded {
  documentId: string;
  documentVersionId: string;
  evidenceId: string;
}

/** Refuses a type the Requirement does not name, before any bytes are stored. */
async function requireType(ctx: OperationContext, spec: Requirement | undefined, slug: string) {
  if (!spec) throw refused(refusals.unknownRequirement());
  if (spec.requires?.documents?.some((e) => e.type === slug)) return;
  const type = await one<{ name: string }>(
    ctx.tx,
    sql`SELECT name FROM document_types WHERE slug = ${slug}`,
  );
  throw refused(refusals.typeNotNeeded(spec.name, type?.name));
}

/** The link a post from the emailed page acts under, checked and left unused, on channel email. */
export const checkEmailLink = (
  ctx: OperationContext,
  executor: ServiceDeps,
  link: ResolvedLink,
  signedInAs: string | undefined,
) =>
  checkMagicLink(ctx.tx, scopeOf(ctx), {
    session: ctx.session,
    linkId: link.id,
    signedInAs,
    caseId: link.caseId,
    requirementId: link.requirementId,
    defaults: executor.defaults,
    channel: "email",
  });

export async function emailAddEvidence(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: EmailEvidenceInput,
): Promise<EmailAdded> {
  const { file } = input;
  checkFileSize(file.sizeBytes, EMAIL_UPLOAD_MAX_BYTES);
  const contentType = file.contentType.trim() || UNKNOWN_CONTENT_TYPE;
  const slug = input.documentTypeSlug;
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  const check = (ctx: OperationContext) => checkEmailLink(ctx, executor, link, input.signedInAs);

  const reserved = await runAs(executor, caller, EMAIL_ADD_EVIDENCE_OPERATION, async (ctx) => {
    const checked = await check(ctx);
    // A participant adds by being asked, which add-evidence's own check holds them to (2).
    if (link.actor.kind !== "external_participant") ctx.require("project.write", link.projectId);
    await requireType(ctx, checked.spec, slug);
    return reservePendingUpload(ctx, {
      documentId: null,
      projectId: link.projectId,
      contentType,
      sizeBytes: file.sizeBytes,
    });
  });

  const stored = await putAndReadBack(executor.ports, reserved.key, file.body, contentType);

  const recorded = await runAs(executor, caller, EMAIL_ADD_EVIDENCE_OPERATION, async (ctx) => {
    ctx.onRollback(() => ctx.ports.storage.delete(reserved.key));
    await check(ctx);
    await refuseArchived(ctx.tx, link.projectId);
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
    // Read by its entry, not from the answer, which names Documents only to a reader of the
    // Project: a participant adds under the System's session with no read of their own (2).
    const added =
      "history_id" in answer && answer.history_id
        ? await one<EmailAdded>(
            ctx.tx,
            sql`SELECT e.id AS "evidenceId", dv.document_id AS "documentId", e.document_version_id AS "documentVersionId"
                  FROM evidence e JOIN document_versions dv ON dv.id = e.document_version_id WHERE e.history_id = ${answer.history_id}`,
          )
        : undefined;
    if (!added) throw new Error("The added file is not on the case.");
    return added;
  });
  await checkUpload(executor, caller, link, recorded.documentVersionId).catch((error: unknown) =>
    console.error("The added file's checks did not run.", cleanError(error)),
  );
  return recorded;
}

/** The Checks on an added file's type, on the link's Case, after its transaction committed. */
async function checkUpload(
  executor: ServiceDeps,
  caller: CallerContext,
  link: ResolvedLink,
  documentVersionId: string,
) {
  const input = {
    project_id: link.projectId,
    case_id: link.caseId,
    document_version_id: documentVersionId,
  };
  const planned = await runAs(executor, caller, EMAIL_ADD_EVIDENCE_OPERATION, async (ctx) => {
    const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
    return ceiling === "off" ? [] : planRuns(ctx.tx, input);
  });
  if (planned.length) await runPlanned(executor, caller, planned);
}
