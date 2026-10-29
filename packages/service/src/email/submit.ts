import { fileTarget, isSatisfying, requirementSpecOf } from "@ofrecord/engine";
import { EMAIL_UPLOAD_MAX_BYTES } from "@ofrecord/schemas/limits";
import { checkMagicLink, consumeMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import {
  type BoundFile,
  bindThenDecide,
  type DecideAfter,
  type FileToBind,
} from "../cases/bind-files.ts";
import { loadCase } from "../cases/load-state.ts";
import { above, checksCeilingInForce } from "../checks/ceiling.ts";
import { planSubmitWith } from "../checks/inputs.ts";
import { newestRuns, runPlanned } from "../checks/operations.ts";
import { settingInForce } from "../checks/run.ts";
import {
  checkFileSize,
  putAndReadBack,
  type ReadBack,
  reservePendingUpload,
  UNKNOWN_CONTENT_TYPE,
} from "../documents/files.ts";
import { refuseArchived } from "../projects.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { requireType } from "./add-evidence.ts";

/**
 * The emailed page's one Submit (wave 7; outside walkthrough slice B; quality api D-5): every file
 * chosen, one per asked document, and the decision the press names, in one transaction under the
 * Case lock, by the same operation a new case's Submit uses (`bindThenDecide`). The link is checked
 * and an upload reserved for each file; the bytes are stored, read back, and their text extracted
 * outside any transaction; the Checks that may hold the submit are asked for over that text before
 * the lock; then the link is used, the files bound, and the Requirement decided, citing what the
 * page showed less what a file replaced, plus each new file. A refusal anywhere records nothing, so
 * the page never says a file was added when the decision was not.
 */
const EMAIL_SUBMIT_OPERATION = "email-submit";

/** A file the page posted, with the document type its row named. */
interface PostedFile {
  body: ReadableStream<Uint8Array>;
  contentType: string;
  sizeBytes: number;
  originalName: string;
  documentTypeSlug: string;
}

export interface EmailSubmitInput {
  signedInAs?: string;
  accessCode?: string;
  /** The recipient's own sign-in on this browser, which the Decision records. */
  signIn?: CallerContext["signIn"];
  files: PostedFile[];
  decide: DecideAfter;
  /** The Evidence the page showed, which the decision cites less what a file replaced. */
  shown: string[];
}

/** The caller a link acts as: its recipient, on channel `email`. */
const callerOf = (link: ResolvedLink): CallerContext => ({
  session: link.session,
  actor: link.actor,
  channel: "email",
});

/**
 * The runs the submit would rest on that are not stored yet, over the files as they will be bound:
 * each Check whose setting in force may hold it, as the hold under the lock plans it.
 */
async function prepareHold(
  executor: ServiceDeps,
  link: ResolvedLink,
  arriving: { slug: string; read: ReadBack; id: string }[],
) {
  const caller = callerOf(link);
  const missing = await runAs(executor, caller, EMAIL_SUBMIT_OPERATION, async (ctx) => {
    const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
    if (ceiling === "off") return [];
    const loaded = await loadCase(ctx, { caseId: link.caseId, projectId: link.projectId });
    const planned = await planSubmitWith(
      ctx.tx,
      { project_id: link.projectId, case_id: link.caseId, requirement_id: link.requirementId },
      arriving.map((a) => {
        const target = fileTarget(loaded.state, link.requirementId, a.slug, link.actor);
        const replaces = "code" in target ? null : (target.replaces?.documentId ?? null);
        const role = "code" in target ? null : (target.role ?? null);
        const text = a.read.extracted && "text" in a.read.extracted ? a.read.extracted.text : null;
        return { fileId: a.id, type: a.slug, role, text, replaces };
      }),
    );
    const holding = planned.filter((p) => above(settingInForce(p, ceiling), "advise"));
    const stored = await newestRuns(ctx.tx, holding, ctx.actor.id, { ceiling });
    return holding.filter((_, i) => stored[i] === null);
  });
  if (missing.length) await runPlanned(executor, caller, missing);
}

/**
 * What a submit answers: the files bound, and whether the files posted went with the decision,
 * which they do only with an Outcome that satisfies the Requirement (the engine's `isSatisfying`);
 * with Return, Reject, or Decline they are neither stored nor checked.
 */
export interface EmailSubmitted {
  bound: BoundFile[];
  filesAdded: boolean;
}

/** Adds every posted file and records the decision, or nothing. */
export async function emailSubmit(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: EmailSubmitInput,
): Promise<EmailSubmitted> {
  for (const f of input.files) checkFileSize(f.sizeBytes, EMAIL_UPLOAD_MAX_BYTES);
  const caller = callerOf(link);
  const check = (ctx: OperationContext) =>
    checkMagicLink(ctx, link, input.signedInAs, input.accessCode);
  const { reserved, posted } = await runAs(
    executor,
    caller,
    EMAIL_SUBMIT_OPERATION,
    async (ctx) => {
      await check(ctx);
      const loaded = await loadCase(ctx, { caseId: link.caseId, projectId: link.projectId });
      const outcome = requirementSpecOf(loaded.state)(link.requirementId)?.outcomes.find(
        (o) => o.name === input.decide.outcome,
      );
      // Only an Outcome that satisfies takes the files; any other decides with none of them.
      const taken = outcome && isSatisfying(outcome.effect) ? input.files : [];
      // A participant adds by being asked, which add-evidence's own check holds them to (2).
      if (taken.length && link.actor.kind !== "external_participant")
        ctx.require("project.write", link.projectId);
      const each = [];
      for (const f of taken) {
        await requireType(ctx, link, f.documentTypeSlug);
        const contentType = f.contentType.trim() || UNKNOWN_CONTENT_TYPE;
        const at = await reservePendingUpload(ctx, {
          documentId: null,
          projectId: link.projectId,
          contentType,
          sizeBytes: f.sizeBytes,
        });
        each.push({ ...at, contentType });
      }
      return { reserved: each, posted: taken };
    },
  );
  const reads: ReadBack[] = [];
  for (const [i, f] of posted.entries()) {
    const at = reserved[i] as (typeof reserved)[number];
    reads.push(await putAndReadBack(executor.ports, at.key, f.body, at.contentType));
  }
  const arriving = posted.map((f, i) => ({
    slug: f.documentTypeSlug,
    read: reads[i] as ReadBack,
    id: (reserved[i] as (typeof reserved)[number]).id,
  }));
  await prepareHold(executor, link, arriving);
  const decider: CallerContext = {
    ...caller,
    magicLink: {
      id: link.id,
      ...(input.signedInAs ? { signedInAs: input.signedInAs } : {}),
      ...(input.accessCode ? { accessCode: input.accessCode } : {}),
    },
    ...(input.signIn ? { signIn: input.signIn } : {}),
  };
  return runAs(executor, decider, "decide", async (ctx) => {
    for (const at of reserved) ctx.onRollback(() => ctx.ports.storage.delete(at.key));
    // Used before anything is bound, in this transaction: a refusal rolls the use back too.
    await consumeMagicLink(ctx, link, input.signedInAs, input.accessCode);
    await refuseArchived(ctx.tx, link.projectId);
    const files: FileToBind[] = posted.map((f, i) => ({
      file_id: (reserved[i] as (typeof reserved)[number]).id,
      original_name: f.originalName || "file",
      document_type_slug: f.documentTypeSlug,
      // Each row names its document; the person chose it by the row they put it in.
      type_source: "person",
      prepared: reads[i] as ReadBack,
    }));
    const { bound } = await bindThenDecide(ctx, {
      projectId: link.projectId,
      caseId: link.caseId,
      requirementId: link.requirementId,
      files,
      decide: input.decide,
      shown: input.shown,
    });
    return { bound, filesAdded: posted.length > 0 };
  });
}
