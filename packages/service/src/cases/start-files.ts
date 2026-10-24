import { uuidv7 } from "@ofrecord/db/ids";
import {
  type Actor,
  type CaseState,
  difference,
  evaluate,
  isSatisfying,
  run,
} from "@ofrecord/engine";
import type { Evaluation, FormSchema } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/commands";
import { fileName } from "@ofrecord/schemas/limits";
import { INTAKE_FILES_TOTAL_BYTES } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { above, checksCeilingInForce } from "../checks/ceiling.ts";
import { expectedValue, parseValue } from "../checks/compare.ts";
import { planIntakeFiles } from "../checks/inputs.ts";
import { newestRuns, runPlanned } from "../checks/operations.ts";
import { settingInForce } from "../checks/run.ts";
import type { Planned } from "../checks/sources.ts";
import {
  type PendingRead,
  pendingReadColumns,
  type ReadBack,
  readOf,
  readStoredFile,
  uploadMissing,
} from "../documents/files.ts";
import { invalidFields } from "../errors.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, OperationContext, ServiceDeps } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * A new case's files and its submit, in `start-case` (wave 7; docs/api-surface.md, start-case;
 * docs/documents.md, Processing): each file is read once, when its bytes arrive (`read-upload`), or
 * here before the transaction for a caller that did not ask; the Checks that may hold the submit are
 * asked before the transaction over that text; under the lock the case starts, the files bind, and
 * the submission the starter is asked is decided, all or nothing (`bindThenDecide`).
 */

type StartInput = z.output<typeof contracts.startCase.input>;

/** What a start's `prepare` read of its files: each file's read, by its upload's id. */
export type FileReads = ReadonlyMap<string, ReadBack>;

/** The caller's uploads a start names, not yet added and not expired; refused when one is gone. */
async function uploadsOf(ctx: OperationContext, input: StartInput) {
  const ids = (input.files ?? []).map((f) => f.file_id);
  const found = await rows<PendingRead & { id: string; size_bytes: number }>(
    ctx.tx,
    sql`SELECT id, ${pendingReadColumns}, size_bytes::float8 AS size_bytes FROM pending_uploads
         WHERE id = ANY(${uuidArray(ids)}) AND project_id = ${input.project_id}
           AND document_id IS NULL AND confirmed_at IS NULL AND expires_at > ${ctx.now}`,
  );
  if (found.length < new Set(ids).size) throw uploadMissing();
  if (found.reduce((sum, u) => sum + u.size_bytes, 0) > INTAKE_FILES_TOTAL_BYTES)
    throw invalidFields([
      { path: ["files"], message: "A new case's files hold at most 256 MB in all." },
    ]);
  return found;
}

/**
 * Before the transaction: reads each named upload not read yet, keeps the read with the upload so
 * a retry reads nothing, and asks for the runs of every Check that may hold the submit and has no
 * stored run over the same text and values, so the hold under the lock reads rows only.
 */
export async function prepareStartFiles(
  deps: ServiceDeps,
  caller: CallerContext,
  input: StartInput,
): Promise<FileReads> {
  if (!input.files?.length) return new Map();
  const name = contracts.startCase.name;
  const uploads = await runAs(deps, caller, name, (ctx) => uploadsOf(ctx, input));
  const reads = new Map<string, ReadBack>();
  for (const u of uploads)
    reads.set(u.id, readOf(u) ?? (await readStoredFile(deps.ports, u.storage_key, u.content_type)));
  if (caller.dryRun) return reads;
  await runAs(deps, caller, name, async (ctx) => {
    for (const u of uploads) {
      const read = reads.get(u.id) as ReadBack;
      if (u.sha256) continue;
      const text = read.extracted && "text" in read.extracted ? read.extracted.text : null;
      await ctx.tx.execute(
        sql`UPDATE pending_uploads SET sha256 = ${read.sha256}, read_size = ${read.size}, read_text = ${text}, read_at = ${ctx.now}
             WHERE id = ${u.id} AND read_at IS NULL`,
      );
    }
  });
  if (!input.submit) return reads;
  const missing = await runAs(deps, caller, name, (ctx) => holdingRunsMissing(ctx, input));
  if (missing.length) await runPlanned(deps, caller, missing);
  return reads;
}

/**
 * The runs a submit of these files would rest on that are not stored yet: each Check of each file's
 * type whose setting in force may hold it, read over the text kept and the intake values, as the
 * hold under the lock will plan them once the files are bound. Nothing where Checks are off.
 */
async function holdingRunsMissing(ctx: OperationContext, input: StartInput): Promise<Planned[]> {
  const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
  if (ceiling === "off") return [];
  const process = await rows<{ intake: string }>(
    ctx.tx,
    sql`SELECT v.definition ->> 'intake' AS intake FROM processes p JOIN process_versions v ON v.id = p.current_version_id
         WHERE p.id = ${input.process_id} AND p.project_id = ${input.project_id}`,
  );
  const form = process[0]?.intake;
  if (!form) return [];
  const intake = await planIntakeFiles(ctx.tx, {
    project_id: input.project_id,
    process_id: input.process_id,
    form,
    values: input.intake_values ?? {},
    files: (input.files ?? []).map((f) => ({
      file_id: f.file_id,
      original_name: f.original_name,
      document_type_slug: f.document_type_slug,
    })),
    ...(input.intake_sources ? { sources: input.intake_sources } : {}),
  });
  const holding = (intake?.planned ?? []).filter((p) =>
    above(settingInForce(p, ceiling), "advise"),
  );
  const stored = await newestRuns(ctx.tx, holding, ctx.actor.id, { ceiling });
  return holding.filter((_, i) => stored[i] === null).map((p) => ({ ...p, moment: "submit" }));
}

/**
 * The submission a new case asks its starter, which its files go toward and its submit decides: an
 * open one waiting on the starter that takes documents; null when there is none.
 */
export function askedOfStarter(evaluation: Evaluation, starter: string) {
  return (
    evaluation.requirements.find(
      (r) =>
        r.kind === "submission" &&
        r.status === "open" &&
        r.waitingOn.includes(starter) &&
        r.evidence.accepts.length > 0,
    ) ?? null
  );
}

/** The Outcome that submits it: the first that satisfies. */
export const submitting = (r: NonNullable<ReturnType<typeof askedOfStarter>>) =>
  r.outcomes.find((o) => isSatisfying(o.effect))?.name ?? null;

/**
 * The intake sources a start keeps (wave 7; docs/interaction-standard.md, EF-3): each names a run
 * of the caller's own, of a value Check comparing that very field, whose value found is the one
 * sent, over a file this start binds; any other is dropped, so the record never says a value came
 * from a file it did not.
 */
export async function keptSources(
  ctx: OperationContext,
  schema: FormSchema,
  values: Record<string, unknown>,
  sources: Record<string, { check_run_id: string }> | undefined,
  /** The uploads this start binds: a source is kept only from a run over one of them (review N3). */
  fileIds: readonly string[],
): Promise<Record<string, ValueSource>> {
  const named = Object.entries(sources ?? {});
  if (!named.length) return {};
  const runs = await rows<{
    id: string;
    check_id: string;
    check_snapshot: {
      answer: { type: string; of?: string; compare?: { with: { field?: string } } };
    };
    compared: { found: string | null } | null;
    inputs: {
      source: string;
      label: string;
      sha256: string | null;
      ref?: { file_ids?: string[] };
    }[];
    created_by_actor_id: string;
  }>(
    ctx.tx,
    sql`SELECT id, check_id, check_snapshot, compared, inputs, created_by_actor_id FROM check_runs
         WHERE id = ANY(${uuidArray(named.map(([, s]) => s.check_run_id))})`,
  );
  return Object.fromEntries(
    named.flatMap(([slug, s]) => {
      const run = runs.find((r) => r.id === s.check_run_id);
      const field = schema.fields.find((f) => f.slug === slug);
      if (!run || !field || !keepable(run, slug, ctx.actor.id, fileIds)) return [];
      if (!foundValue(run, field.type, values[slug])) return [];
      // Kept with the Check and the file it read, so the case's own runs know it by itself.
      const read = run.inputs.find((i) => i.source === "document_text");
      const source: ValueSource = {
        check_run_id: run.id,
        check_id: run.check_id,
        sha256: read?.sha256 ?? null,
        document: read?.label ?? "file",
      };
      return [[slug, source]];
    }),
  );
}

type SourceRun = {
  check_snapshot: { answer: { type: string; of?: string; compare?: { with: { field?: string } } } };
  compared: { found: string | null } | null;
  inputs: { ref?: { file_ids?: string[] } }[];
  created_by_actor_id: string;
};

/** A run of the caller's own, of a value Check comparing `slug`, over a file this start binds. */
const keepable = (run: SourceRun, slug: string, actorId: string, fileIds: readonly string[]) => {
  const { answer } = run.check_snapshot;
  return (
    run.created_by_actor_id === actorId &&
    answer.type === "value" &&
    answer.compare?.with.field === slug &&
    run.inputs.some((i) => (i.ref?.file_ids ?? []).some((id) => fileIds.includes(id)))
  );
};

/** Whether the run found the very value sent. */
const foundValue = (run: SourceRun, fieldType: string, sent: unknown) => {
  if (!run.compared?.found) return false;
  const { of } = run.check_snapshot.answer;
  const kind = of === "date" || of === "text" ? of : "amount";
  const found = parseValue(kind, run.compared.found);
  return found !== null && found.value === expectedValue(fieldType, sent);
};

/** Where an intake value came from, as the form response keeps it (wave 7). */
export interface ValueSource {
  check_run_id: string;
  check_id: string;
  /** The SHA-256 of the file the run read, as its input recorded it. */
  sha256: string | null;
  /** What the file is, as the run named it: its type's name. */
  document: string;
}

/**
 * A start's dry run with its files and submit (wave 7), in the engine alone, so its confirmation
 * says whom the case goes to: each file bound as a new document of its type toward the submission
 * asked of the starter, then that submission decided. Checks are not run; the press runs them.
 */
export function previewFiles(
  started: { state: CaseState; after: Evaluation },
  input: StartInput,
  actor: Actor,
  now: Date,
): { after: Evaluation; difference: ReturnType<typeof difference> } | null {
  const asked = askedOfStarter(started.after, actor.id);
  if (!asked) return null;
  let state = started.state;
  for (const f of input.files ?? []) {
    const documentId = uuidv7();
    const added = run(
      state,
      {
        command: "add-evidence",
        evidenceId: uuidv7(),
        kind: "document",
        requirementId: asked.id,
        documentId,
        documentVersionId: uuidv7(),
        documentTypeSlug: f.document_type_slug,
        fileSha256: f.file_id,
      },
      actor,
      now,
    );
    if (!added.ok) return null;
    state = {
      ...added.state,
      names: {
        ...added.state.names,
        documents: {
          ...added.state.names.documents,
          [documentId]: f.name ?? fileName(f.original_name),
        },
      },
    };
  }
  const outcome = submitting(asked);
  if (input.submit && outcome) {
    const decided = run(
      state,
      { command: "decide", requirementId: asked.id, decisionId: uuidv7(), outcome },
      actor,
      now,
      actor.id,
    );
    if (!decided.ok) return null;
    state = decided.state;
  }
  const after = evaluate(state, now, actor, actor.id);
  return { after, difference: difference(started.after, after) };
}
