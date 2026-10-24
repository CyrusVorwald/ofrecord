import type { CommandOutput, Decide, TypeSource } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import type { ReadBack } from "../documents/files.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { caseCommands, runCaseCommand } from "./command.ts";

/**
 * Binding files, then deciding (wave 7; quality api D-5): the one service operation a new case's
 * Submit, the case page's drop, and the emailed participant page's one Submit share, in the
 * caller's transaction under the Case lock. Each file is added by `add-evidence`, where the engine's
 * `fileTarget` puts it, each its own history entry, then, given `decide`, the Requirement is
 * decided as every channel decides it, its Checks held under the lock. A refusal at any step rolls
 * the whole back, so nothing is half-made. Each file was read before the transaction (`prepared`),
 * so no bytes are read and no model is asked while the Case is locked.
 */

/** A file to bind: an upload of the caller's, its type and where the type came from, and its read. */
export interface FileToBind {
  file_id: string;
  original_name: string;
  document_type_slug: string;
  type_source: TypeSource;
  check_run_id?: string | undefined;
  /** The new Document's name, the file's own when absent. */
  name?: string | undefined;
  /** A new Document beside one of its type already bound, which the person chose. */
  as_new?: boolean | undefined;
  prepared: ReadBack;
}

/** What a decision after the files carries, as `decide`'s body names it, less its Requirement. */
export type DecideAfter = Omit<z.output<typeof Decide>, "requirement_id" | "evidence_ids">;

/** A file bound: its Evidence item, and the item it replaced as a new Version of its Document. */
export interface BoundFile {
  evidenceId: string;
  documentVersionId: string;
  supersedes: string | null;
}

type Output = z.input<typeof CommandOutput>;

/**
 * Binds `files` toward `requirementId`, then decides it when `decide` is given. `shown` is what the
 * decider was shown, when a page showed it (the emailed page): the decision cites it less what a
 * file replaced, plus each new file, the one citation rule (docs/api-surface.md, Emailed pages);
 * absent, it cites every current item, as every other channel does. Answers each bound file and the
 * last command's answer.
 */
export async function bindThenDecide(
  ctx: OperationContext,
  input: {
    projectId: string;
    caseId: string;
    requirementId: string;
    files: FileToBind[];
    decide?: DecideAfter;
    shown?: string[];
    /** The caller reads the Case itself after, so no command's answer is built (review S8). */
    answerless?: boolean;
  },
): Promise<{ bound: BoundFile[]; answer: Output | null }> {
  // Each command is its own entry; only the request's own entry carries its idempotency key.
  const { idempotencyKey: _, ...each } = ctx;
  const bound: BoundFile[] = [];
  let answer: Output | null = null;
  for (const [i, { prepared, ...file }] of input.files.entries()) {
    // Only the last command's answer is read, and none when the caller reads the Case itself.
    const last = !input.decide && i === input.files.length - 1;
    answer = await runCaseCommand(each, caseCommands["add-evidence"], {
      projectId: input.projectId,
      caseId: input.caseId,
      body: { kind: "document", requirement_id: input.requirementId, ...file },
      prepared,
      answerless: input.answerless === true || !last,
    });
    bound.push(await boundBy(ctx, answer));
  }
  if (!input.decide) return { bound, answer };
  const replaced = new Set(bound.flatMap((b) => (b.supersedes ? [b.supersedes] : [])));
  const cited = input.shown && [
    ...input.shown.filter((id) => !replaced.has(id) && !bound.some((b) => b.evidenceId === id)),
    ...bound.map((b) => b.evidenceId),
  ];
  answer = await runCaseCommand(each, caseCommands.decide, {
    projectId: input.projectId,
    caseId: input.caseId,
    body: {
      requirement_id: input.requirementId,
      ...input.decide,
      ...(cited ? { evidence_ids: cited } : {}),
    },
    answerless: input.answerless === true,
  });
  return { bound, answer };
}

/**
 * The file a command bound, read by its entry, not from the answer, which names Documents only to
 * a reader of the Project: a participant adds under the System's session with no read of their own.
 */
async function boundBy(ctx: OperationContext, answer: Output): Promise<BoundFile> {
  const historyId = "history_id" in answer ? answer.history_id : null;
  const [found] = historyId
    ? await rows<BoundFile>(
        ctx.tx,
        sql`SELECT e.id AS "evidenceId", e.document_version_id AS "documentVersionId", e.supersedes_evidence_id AS supersedes
              FROM evidence e WHERE e.history_id = ${historyId}`,
      )
    : [];
  if (!found) throw new Error("The bound file is not on the case.");
  return found;
}
