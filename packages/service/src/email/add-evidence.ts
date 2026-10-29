import { fileTarget, refusals } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { checkMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import { RequirementCatalog } from "../cases/catalog.ts";
import { caseCommands, runCaseCommand } from "../cases/command.ts";
import { loadCase } from "../cases/load-state.ts";
import { checksCeilingInForce } from "../checks/ceiling.ts";
import { planRuns } from "../checks/inputs.ts";
import { runPlanned } from "../checks/operations.ts";
import { refused } from "../errors.ts";
import { refuseArchived } from "../projects.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { one } from "../session/index.ts";
import { discardStaged, readStaged, type StagedFile } from "./staged.ts";

/**
 * Adding a file from the emailed page (docs/api-surface.md, Emailed pages): the link's recipient
 * adds a document the Requirement asks for, and it is bound toward that Requirement as Evidence on
 * channel `email`. The link authorizes it and stays unused, so the same page can then record the
 * decision. It is a service method, not a registry operation, since a link authorizes nothing else
 * through the registry but `decide`.
 *
 * The file arrives staged (`emailStageFile`: its upload reserved, its bytes stored as they came),
 * and this operation owns it: whatever the answer, a file not added is deleted. Two transactions
 * with the read between them, so the Case is never locked while a file is read: the first checks
 * the link, the page's key, the permission, and that the Requirement asks for the type; the staged
 * bytes are read back, hashed, and their text extracted; the second checks the link again under the
 * Case lock and runs `add-evidence` with the upload, which adds it by the rule every channel uses
 * (cases/command.ts, `mapUploadedEvidence`). The unconfirmed row of a file not added is left for the
 * worker's sweep. Once the file is added,
 * the Checks on its type run over the text extracted before the lock (docs/assisted-submission.md,
 * Where Checks run); with Checks off none run. The file's Checks job, enqueued as in every channel,
 * retries a run that did not answer. A page's one Submit of files and a decision is `emailSubmit`.
 */
const EMAIL_ADD_EVIDENCE_OPERATION = "email-add-evidence";

export interface EmailEvidenceInput {
  /** The Actor of a signed-in session on the same browser, if any, for the sign-in rule. */
  signedInAs?: string;
  /** The proof of the access code a participant entered on this browser (wave 7). */
  accessCode?: string;
  /** The file the page posted, stored as it arrived. */
  file: StagedFile;
  documentTypeSlug: string;
  /** The Document's name; the file's name when absent. Ignored for a newer Version. */
  name?: string;
  /**
   * The page's one-time key, rendered into its form: a post that repeats it (a reload, a second
   * press, the back button) answers the file already added and adds no new Version.
   */
  uploadKey?: string;
}

interface EmailAdded {
  documentId: string;
  documentVersionId: string;
  evidenceId: string;
  /** The Evidence item the file replaced as a new Version of its Document, if any. */
  supersedes: string | null;
}

/** The file added from a page, and whether a repeat of the page's post found it already added. */
export type EmailAddedFile = EmailAdded & { repeated: boolean };

/** A page's one-time key as the history entry keeps it, for this link alone; none when malformed. */
const keyOf = (link: ResolvedLink, uploadKey: string | undefined) =>
  uploadKey && /^[A-Za-z0-9_-]{16,64}$/.test(uploadKey)
    ? `email-upload:${link.id}:${uploadKey}`
    : undefined;

/** The file a post with this key already added: its entry is this person's, on this Case. */
const priorAdd = (ctx: OperationContext, link: ResolvedLink, key: string) =>
  one<EmailAdded>(
    ctx.tx,
    sql`SELECT e.id AS "evidenceId", dv.document_id AS "documentId", e.document_version_id AS "documentVersionId", e.supersedes_evidence_id AS supersedes
          FROM case_history h JOIN evidence e ON e.history_id = h.id JOIN document_versions dv ON dv.id = e.document_version_id
         WHERE h.case_id = ${link.caseId} AND h.actor_id = ${link.actor.id} AND h.idempotency_key = ${key}`,
  );

/** Refuses a type the Requirement does not take, by the engine's rule, before any bytes are stored. */
export async function requireType(ctx: OperationContext, link: ResolvedLink, slug: string) {
  const loaded = await loadCase(ctx, { caseId: link.caseId, projectId: link.projectId });
  const target = fileTarget(loaded.state, link.requirementId, slug, link.actor);
  if ("code" in target) throw refused(target);
  // An outside participant sends only a type asked of them or one an outside party may send, as
  // their page offers (wave 7, ET-10; review N5), never one only the Organization holds.
  if (link.actor.kind !== "external_participant") return;
  const spec = RequirementCatalog.of(loaded.definition, loaded.state.changes).spec(
    link.requirementId,
  );
  if ((spec?.requires?.documents ?? []).some((d) => d.type === slug)) return;
  const outside = await one<{ outside: boolean }>(
    ctx.tx,
    sql`SELECT outside FROM document_types WHERE slug = ${slug}`,
  );
  if (!outside?.outside)
    throw refused(
      refusals.typeNotNeeded(
        spec?.name ?? link.requirementId,
        loaded.state.names.documentTypes[slug],
      ),
    );
}

export async function emailAddEvidence(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: EmailEvidenceInput,
): Promise<EmailAddedFile> {
  const added = await addStaged(executor, link, input).catch(async (error: unknown) => {
    await discardStaged(executor.ports, [input.file]);
    throw error;
  });
  // A repeat answers the file added before; its own bytes are not kept.
  if (added.repeated) await discardStaged(executor.ports, [input.file]);
  return added;
}

async function addStaged(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: EmailEvidenceInput,
): Promise<EmailAddedFile> {
  const { file } = input;
  const slug = input.documentTypeSlug;
  const key = keyOf(link, input.uploadKey);
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  const check = (ctx: OperationContext) =>
    checkMagicLink(ctx, link, input.signedInAs, input.accessCode);
  const again = async () =>
    key
      ? await runAs(executor, caller, EMAIL_ADD_EVIDENCE_OPERATION, (ctx) =>
          priorAdd(ctx, link, key),
        )
      : undefined;

  const prior = await runAs(executor, caller, EMAIL_ADD_EVIDENCE_OPERATION, async (ctx) => {
    await check(ctx);
    const prior = key ? await priorAdd(ctx, link, key) : undefined;
    if (prior) return prior;
    // A participant adds by being asked, which add-evidence's own check holds them to (2).
    if (link.actor.kind !== "external_participant") ctx.require("project.write", link.projectId);
    await requireType(ctx, link, slug);
    return undefined;
  });

  if (prior) return { ...prior, repeated: true };
  const stored = await readStaged(executor.ports, file);

  // The entry carries the page's key, unique per person, so two posts racing add the file once.
  const keyed: CallerContext = key ? { ...caller, idempotencyKey: key } : caller;
  const recorded = await runAs(executor, keyed, EMAIL_ADD_EVIDENCE_OPERATION, async (ctx) => {
    ctx.onRollback(() => ctx.ports.storage.delete(file.key));
    await check(ctx);
    await refuseArchived(ctx.tx, link.projectId);
    const answer = await runCaseCommand(ctx, caseCommands["add-evidence"], {
      projectId: link.projectId,
      caseId: link.caseId,
      body: {
        kind: "document",
        requirement_id: link.requirementId,
        file_id: file.id,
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
            sql`SELECT e.id AS "evidenceId", dv.document_id AS "documentId", e.document_version_id AS "documentVersionId", e.supersedes_evidence_id AS supersedes
                  FROM evidence e JOIN document_versions dv ON dv.id = e.document_version_id WHERE e.history_id = ${answer.history_id}`,
          )
        : undefined;
    if (!added) throw new Error("The added file is not on the case.");
    return added;
  }).catch(async (error: unknown) => {
    // The other post of the race added it first; this one answers that file.
    const prior = await again();
    if (prior) return { ...prior, repeated: true as const };
    throw error;
  });
  if ("repeated" in recorded) return recorded;
  // At once, so the page after lists them; the job the file enqueued, as in every channel, asks
  // again for a run that did not answer and records a failure as the worker does (quality J-3).
  await checkUpload(executor, caller, link, recorded.documentVersionId).catch(() => undefined);
  return { ...recorded, repeated: false };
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
