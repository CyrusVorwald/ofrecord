import { uuidv7 } from "@ofrecord/db/ids";
import {
  type BriefSection,
  basisKey,
  caseBriefSections,
  formatDate,
  outsideTextSentence,
} from "@ofrecord/engine";
import type { Outline, PageDoc, PageKind } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/assistant";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { type DraftRow, draftCaseStandings, statusOf, supersedeDrafts } from "../drafts/store.ts";
import {
  caseNotFound,
  inFlight,
  invalid,
  notFound,
  refused,
  ServiceError,
  whileBusy,
} from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { MEETING_AI_OFF, meetingsWithAiOff } from "../meetings/operations.ts";
import { readProject, refuseIfArchived } from "../projects.ts";
import { runAs } from "../registry/context.ts";
import {
  type CallerContext,
  implement,
  type OperationContext,
  type RegistryDeps,
  type ServiceDeps,
} from "../registry/definition.ts";
import { IN_FLIGHT_TAKEOVER_MS } from "../registry/idempotency.ts";
import { one, rows, type Tx, withSession } from "../session/index.ts";
import { jsonb, lockTx, uuidArray } from "../sql.ts";
import { type BriefMade, type BriefPlan, briefTask } from "./brief.ts";
import { assistantSetting, refuseOffOwnPage, refuseUnlessServed } from "./enabled.ts";
import type { KeepWrite } from "./reads.ts";
import { reserveTurn } from "./running.ts";
import { failure, runTurn, type TurnOutcome } from "./turn.ts";

/**
 * `draft-case-brief` and `get-case-brief` (ADR 0018, section 4; docs/api-surface.md, wave 6): the
 * brief is stored `drafting` in `case_briefs`, keyed by its run, before the assistant's turn is
 * worked as the person on the assistant's channel, each Draft named on it as it is made; then it
 * ends `ready` with what it was made from, so a later read says whether anything has changed since,
 * or `failed`, its Drafts set aside (quality F-7). The job a transcript sets off runs the same two
 * steps as the person who uploaded or linked the meeting (`makeBrief`, `storeBrief`). A read says
 * which brief is being drafted: the person's, with its row id, the turn any of their tabs follows,
 * or the job's (`briefDrafting`).
 */

type DraftInput = z.output<typeof contracts.draftCaseBrief.input>;
type Brief = z.output<typeof contracts.getCaseBrief.output>["brief"];
type Drafting = z.output<typeof contracts.getCaseBrief.output>["drafting"];
type Trigger = "person" | "transcript";

/** What a brief is about: a Case, and the Outline it fills, the Meeting its minutes are of. */
interface BriefAt {
  projectId: string;
  caseId: string;
  outlineId?: string | undefined;
  meetingId?: string | undefined;
}

/** The brief's row, and what its turn made; none when an earlier try of the run stored it ready. */
interface Prepared {
  at: BriefAt;
  briefId: string;
  made: { outcome: TurnOutcome; brief: BriefMade } | null;
}

/** The Case as a brief needs it: its number and title, and its Process version's Outlines. */
async function caseOf(tx: Tx, at: BriefAt) {
  const found = await one<{ number: number; title: string; definition: { outlines?: Outline[] } }>(
    tx,
    sql`SELECT c.number, c.title, pv.definition FROM cases c
          JOIN process_versions pv ON pv.id = c.process_version_id
         WHERE c.id = ${at.caseId} AND c.project_id = ${at.projectId}`,
  );
  if (!found) throw caseNotFound();
  return found;
}

const meetingTitle = async (tx: Tx, at: BriefAt) =>
  at.meetingId
    ? ((
        await one<{ title: string }>(
          tx,
          sql`SELECT m.title FROM meetings m JOIN meeting_cases mc ON mc.meeting_id = m.id
               WHERE m.id = ${at.meetingId} AND mc.case_id = ${at.caseId}`,
        )
      )?.title ?? null)
    : null;

/** What the turn is asked to write: the case brief's sections, or an Outline's, and the page. */
async function planOf(
  tx: Tx,
  deps: Pick<ServiceDeps, "defaults" | "ports">,
  session: CallerContext["session"],
  at: BriefAt,
  now: Date,
): Promise<BriefPlan> {
  const c = await caseOf(tx, at);
  const meeting = await meetingTitle(tx, at);
  if (at.meetingId && meeting === null) throw notFound("That meeting is not on this case.");
  // Minutes of a meeting whose AI is off are written by a person (ADR 0018, section 6).
  if (
    at.meetingId &&
    (await meetingsWithAiOff({ tx, session, ...deps }, [at.meetingId])).has(at.meetingId)
  )
    throw refused({ code: "meeting-ai-off", message: MEETING_AI_OFF });
  const base = { projectId: at.projectId, caseId: at.caseId };
  if (!at.outlineId)
    return {
      ...base,
      name: "the case brief",
      sections: caseBriefSections,
      page: { kind: "analysis", title: `Case brief, ${formatDate(now)}` },
    };
  const outline = c.definition.outlines?.find((o) => o.id === at.outlineId);
  if (!outline)
    throw refused({
      code: "unknown-outline",
      message: "This case's process has no such outline.",
    });
  if (at.meetingId && outline.kind !== "minutes")
    throw invalid("Only minutes are drafted from a meeting.");
  const sections: BriefSection[] = outline.sections;
  return {
    ...base,
    name: meeting ? `the ${outline.name} of the meeting ${meeting}` : `the ${outline.name}`,
    sections,
    page: {
      kind: outline.kind as PageKind,
      title: meeting ? `${outline.name}: ${meeting}` : outline.name,
      outline_id: outline.id,
      ...(at.meetingId ? { meeting_id: at.meetingId } : {}),
    },
  };
}

/**
 * The run a brief is drafted under (quality F-7): the job's id, or the request's idempotency key,
 * which finds the row a try stored; `takeOver` takes over a row still drafting, as a job's next
 * try does once the last lost its lease, where a person's retry waits for one still in its time.
 */
export interface BriefRun {
  key: string | null;
  id?: string | undefined;
  takeOver: boolean;
}

/** A brief row as a retry of its run finds it. */
interface RunRow {
  id: string;
  status: "drafting" | "ready";
  case_id: string;
  outline_id: string | null;
  meeting_id: string | null;
  draft_id: string | null;
  follow_up_draft_ids: string[];
  created_at: Date;
}

/** The refusal of a Draft to a brief that already ended: nothing more is drafted in it. */
const briefEnded = () =>
  new ServiceError("conflict", "This brief has already ended. Draft it again.");

/** The Drafts a brief row names: its page's and its follow-ups'. */
const namedBy = (row: Pick<RunRow, "draft_id" | "follow_up_draft_ids">): string[] =>
  [row.draft_id, ...row.follow_up_draft_ids].filter((id): id is string => id !== null);

/**
 * Ends a drafting brief `failed` as the person, setting aside the Drafts it names in the same
 * commit, each told as superseded: a brief that did not finish leaves no open Draft behind.
 */
async function failBrief(ctx: OperationContext, id: string): Promise<void> {
  const row = await one<RunRow>(
    ctx.tx,
    sql`SELECT draft_id, follow_up_draft_ids FROM case_briefs
         WHERE id = ${id} AND status = 'drafting' FOR UPDATE`,
  );
  if (!row) return;
  await supersedeDrafts(ctx, namedBy(row));
  await ctx.tx.execute(sql`UPDATE case_briefs SET status = 'failed' WHERE id = ${id}`);
}

/** Ends the brief `failed` in a transaction of its own (`failBrief`). */
export const endBrief = (deps: ServiceDeps, caller: CallerContext, id: string) =>
  runAs(deps, caller, contracts.draftCaseBrief.name, (ctx) => failBrief(ctx, id));

/**
 * Ends `failed` the person's briefs of the same Case, Outline, and Meeting left drafting past their
 * time, their process gone, with their Drafts set aside, before a new one drafts: a brief asked with
 * no key is found by nothing else, and its turn would otherwise answer its open Drafts again.
 */
async function failDead(ctx: OperationContext, at: BriefAt) {
  const dead = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM case_briefs
         WHERE owner_actor_id = ${ctx.actor.id} AND status = 'drafting' AND ${sameBrief(at)}
           AND created_at <= ${new Date(ctx.now.getTime() - IN_FLIGHT_TAKEOVER_MS)}`,
  );
  for (const { id } of dead) await failBrief(ctx, id);
}

/**
 * What a retry of the run does with the row an earlier try stored: refused for another scope,
 * true for a `ready` one, answered as it is; one still drafting is taken over, its Drafts set aside
 * and the row failed, or, for a person's retry while it is in its time, answered `in_flight`.
 */
async function retaken(
  ctx: OperationContext,
  found: RunRow,
  at: BriefAt,
  run: BriefRun,
): Promise<boolean> {
  if (
    found.case_id !== at.caseId ||
    found.outline_id !== (at.outlineId ?? null) ||
    found.meeting_id !== (at.meetingId ?? null)
  )
    throw new ServiceError(
      "idempotency_mismatch",
      "This idempotency key was already used with a different request.",
    );
  if (found.status === "ready") return true;
  const live = ctx.now.getTime() - found.created_at.getTime() < IN_FLIGHT_TAKEOVER_MS;
  if (live && !run.takeOver) throw inFlight();
  await failBrief(ctx, found.id);
  return false;
}

/**
 * Stores the brief `drafting` before its turn, keyed by its run, as the person. A retry of the run
 * finds the row an earlier try stored: a `ready` one is answered as it is; one still drafting is
 * taken over, its Drafts set aside and the row failed, or, for a person's retry while it is in its
 * time, answered `in_flight`. A try that failed left the key to the next.
 */
async function openBrief(
  deps: ServiceDeps,
  caller: CallerContext,
  at: BriefAt,
  trigger: Trigger,
  sourceMeetingId: string | null,
  run: BriefRun,
): Promise<{ id: string; ready: boolean }> {
  return runAs(deps, caller, contracts.draftCaseBrief.name, async (ctx) => {
    const found = run.key
      ? await one<RunRow>(
          ctx.tx,
          sql`SELECT id, status, case_id, outline_id, meeting_id, draft_id, follow_up_draft_ids,
                     created_at FROM case_briefs
               WHERE owner_actor_id = ${ctx.actor.id} AND run_key = ${run.key} AND status <> 'failed'
               FOR UPDATE`,
        )
      : null;
    if (found && (await retaken(ctx, found, at, run))) return { id: found.id, ready: true };
    await failDead(ctx, at);
    const id = run.id ?? uuidv7();
    const [stored] = await rows<{ id: string }>(
      ctx.tx,
      sql`INSERT INTO case_briefs (id, organization_id, project_id, case_id, owner_actor_id,
            outline_id, meeting_id, source_meeting_id, trigger, status, run_key, created_at,
            created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${at.projectId}, ${at.caseId}, ${ctx.actor.id},
            ${at.outlineId ?? null}, ${at.meetingId ?? null}, ${sourceMeetingId}, ${trigger},
            'drafting', ${run.key}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT (organization_id, owner_actor_id, run_key)
            WHERE run_key IS NOT NULL AND status <> 'failed' DO NOTHING
          RETURNING id`,
    );
    // Another try of the run stored its row first.
    if (!stored) throw inFlight();
    return { id, ready: false };
  });
}

/** Names each Draft the brief makes on its row, in the Draft's own commit: its page or a follow-up. */
const keepOnBrief =
  (id: string): KeepWrite =>
  async (ctx, entry, draft) => {
    if (!draft) return;
    const named = await ctx.tx.execute(
      entry.operation === "create-page"
        ? sql`UPDATE case_briefs SET draft_id = ${draft.id} WHERE id = ${id} AND status = 'drafting'`
        : sql`UPDATE case_briefs SET follow_up_draft_ids = array_append(follow_up_draft_ids, ${draft.id}::uuid)
               WHERE id = ${id} AND status = 'drafting'`,
    );
    if (named.rowCount !== 1) throw briefEnded();
  };

/**
 * Works the brief's turn as the person on the assistant's channel, before any transaction opens:
 * refused where the assistant does not serve them, or the Outline or the meeting is not the case's.
 * Its row is stored `drafting` first and names each Draft as it is made; a brief that does not
 * finish ends `failed`, its Drafts set aside (quality F-7).
 */
export async function makeBrief(
  deps: RegistryDeps,
  caller: CallerContext,
  at: BriefAt,
  trigger: Trigger,
  run: BriefRun,
  sourceMeetingId: string | null = null,
): Promise<Prepared> {
  const plan = await withSession(deps.db, caller.session, async (tx) => {
    refuseUnlessServed(await assistantSetting(tx, deps, caller.session.organizationId));
    return planOf(tx, deps, caller.session, at, deps.clock.now());
  });
  const opened = await openBrief(deps, caller, at, trigger, sourceMeetingId, run);
  if (opened.ready) return { at, briefId: opened.id, made: null };
  const task = briefTask(plan);
  const { idempotencyKey: _key, ...person } = caller;
  const outcome = await runTurn({
    deps,
    execute: deps.registryCall,
    caller: { ...person, channel: "assistant", turn: { personText: "", readOutsideText: false } },
    scope: { kind: "case", projectId: at.projectId, caseId: at.caseId },
    history: [],
    text: "",
    task,
    keep: keepOnBrief(opened.id),
  });
  if (outcome.ended) {
    await endBrief(deps, caller, opened.id);
    if (outcome.ended.how === "stopped")
      throw new ServiceError("unavailable", "You stopped the assistant. Nothing was kept.");
    failure(outcome.ended.error);
  }
  return { at, briefId: opened.id, made: { outcome, brief: task.made } };
}

/**
 * What a brief rests on now, as the reader reads it: the Case's version (every command moves it),
 * each live context item and its content, each meeting's transcript by count and last line, and
 * the Case's Comments and their edits. One canonical string, hashed.
 */
async function basisOf(tx: Tx, caseId: string) {
  const items = await rows<{ item: string }>(
    tx,
    sql`SELECT 'case:' || version AS item FROM cases WHERE id = ${caseId}
        UNION ALL
        SELECT 'context:' || x.id || ':' || coalesce(ci.content_hash, '') || ':' || x.occurred_at
          FROM case_context x LEFT JOIN context_items ci ON ci.id = x.id
         WHERE x.case_id = ${caseId} AND x.unlinked_at IS NULL
           AND (x.linked_by <> 'suggestion' OR x.confirmed_at IS NOT NULL)
        UNION ALL
        SELECT 'transcript:' || mc.meeting_id || ':' || count(s.id) || ':' || coalesce(max(s.sequence), 0)
          FROM meeting_cases mc LEFT JOIN transcript_segments s ON s.meeting_id = mc.meeting_id
           AND s.excluded_attendee_id IS NULL AND s.redacted_at IS NULL
         WHERE mc.case_id = ${caseId} GROUP BY mc.meeting_id
        UNION ALL
        SELECT 'comments:' || count(v.id) || ':' || count(DISTINCT c.id) FILTER (WHERE c.deleted_at IS NOT NULL)
          FROM comments c LEFT JOIN comment_versions v ON v.comment_id = c.id WHERE c.case_id = ${caseId}`,
  );
  const version = Number(items.find((i) => i.item.startsWith("case:"))?.item.slice(5) ?? 0);
  const key = basisKey({
    case_version: version,
    items: items.map((i) => i.item).filter((i) => !i.startsWith("case:")),
  });
  return { basis: { case_version: version, items: items.length }, hash: sha256Hex(key) };
}

interface BriefRow {
  id: string;
  case_id: string;
  outline_id: string | null;
  meeting_id: string | null;
  source_meeting_id: string | null;
  trigger: Trigger;
  draft_id: string | null;
  follow_up_draft_ids: string[];
  basis_hash: string;
  coverage: { sentence?: string };
  read_outside_text: boolean;
  dropped_lines: number;
  adapter: string;
  model_name: string;
  model_version: string;
  made_at: Date;
}

const briefColumns = sql`id, case_id, outline_id, meeting_id, source_meeting_id, trigger, draft_id, follow_up_draft_ids,
  basis_hash, coverage, read_outside_text, dropped_lines, adapter, model_name, model_version, made_at`;

/** The same brief as its newest: one owner, Case, Outline, and Meeting. */
const sameBrief = (at: BriefAt) =>
  sql`case_id = ${at.caseId} AND outline_id IS NOT DISTINCT FROM ${at.outlineId ?? null}
      AND meeting_id IS NOT DISTINCT FROM ${at.meetingId ?? null}::uuid`;

/** Sets aside the open Drafts of the ready briefs a newer one replaces, each told as superseded. */
async function supersedeEarlier(ctx: OperationContext, at: BriefAt) {
  const [earlier] = await rows<{ ids: string[] }>(
    ctx.tx,
    sql`SELECT coalesce(array_agg(x), '{}') AS ids FROM case_briefs b,
               unnest(array_append(b.follow_up_draft_ids, b.draft_id)) x
         WHERE b.owner_actor_id = ${ctx.actor.id} AND b.status = 'ready' AND ${sameBrief(at)}
           AND x IS NOT NULL`,
  );
  await supersedeDrafts(ctx, earlier?.ids ?? []);
}

/**
 * Ends the brief the turn made `ready`, as the person, with what it was made from. One brief of a
 * Case, Outline, and Meeting stands for a person at a time (wave 6 fix phase, F8), so a second that
 * finished alongside sees the first and sets it aside. A brief an earlier try of the run stored is
 * answered as it is.
 */
export async function storeBrief(ctx: OperationContext, prepared: Prepared): Promise<Brief> {
  const { at, briefId: id } = prepared;
  const readBack = async () =>
    shownBrief(
      ctx.tx,
      (await one<BriefRow>(
        ctx.tx,
        sql`SELECT ${briefColumns} FROM case_briefs WHERE id = ${id}`,
      )) as BriefRow,
    );
  if (!prepared.made) return readBack();
  const { outcome, brief: made } = prepared.made;
  // Stored outside the registry's own check, so it holds the Project as every write does: a
  // Project archived while the brief was drafted refuses it, and the brief ends failed.
  refuseIfArchived(await readProject(ctx.tx, at.projectId, { lock: true, visible: false }));
  await lockTx(ctx.tx, "brief", `${ctx.actor.id}:${at.caseId}`);
  await supersedeEarlier(ctx, at);
  const { basis, hash } = await basisOf(ctx.tx, at.caseId);
  const ready = await ctx.tx.execute(
    sql`UPDATE case_briefs
           SET status = 'ready', draft_id = ${made.draftId},
               follow_up_draft_ids = ${uuidArray(made.followUps)}, basis = ${jsonb(basis)},
               basis_hash = ${hash},
               coverage = ${jsonb({ sentence: outcome.coverage.sentence, read: outcome.coverage.read })},
               read_outside_text = ${outcome.readOutsideText}, dropped_lines = ${made.dropped},
               adapter = ${outcome.model.adapter}, model_name = ${outcome.model.name},
               model_version = ${outcome.model.version}, made_at = ${ctx.now}
         WHERE id = ${id} AND status = 'drafting'`,
  );
  if (ready.rowCount !== 1) throw briefEnded();

  // The person's pages hear of the brief as of its Draft, which the Brief tab reads (ADR 0011).
  if (made.draftId)
    ctx.emit([
      {
        type: "draft.changed",
        subjectId: made.draftId,
        projectId: at.projectId,
        caseId: at.caseId,
        payload: { draft_id: made.draftId, change: "made" },
      },
    ]);
  return readBack();
}

/** The brief as the reader reads it now: its Drafts where they stand, and whether it is stale. */
async function shownBrief(tx: Tx, row: BriefRow): Promise<NonNullable<Brief>> {
  const ids = [row.draft_id, ...row.follow_up_draft_ids].filter((x): x is string => x !== null);
  const drafts = ids.length
    ? await rows<DraftRow>(
        tx,
        sql`SELECT id, project_id, case_id, owner_actor_id, operation, input, amended_input, base_version,
                   confirmation, status FROM drafts WHERE id = ANY(${uuidArray(ids)})`,
      )
    : [];
  const stood = await draftCaseStandings(tx, drafts);
  const status = (d: DraftRow) => statusOf(d, stood.get(d.id) ?? { version: null, settled: null });
  const byId = new Map(drafts.map((d) => [d.id, d]));
  const page = row.draft_id ? byId.get(row.draft_id) : undefined;
  const input = (page?.amended_input ?? page?.input ?? {}) as Record<string, unknown>;
  const now = await basisOf(tx, row.case_id);
  return {
    id: row.id,
    case_id: row.case_id,
    outline_id: row.outline_id,
    meeting_id: row.meeting_id,
    source_meeting_id: row.source_meeting_id,
    trigger: row.trigger,
    made_at: row.made_at.toISOString(),
    stale: now.hash !== row.basis_hash,
    draft: page
      ? {
          id: page.id,
          status: status(page),
          title: String(input.title ?? ""),
          kind: String(input.kind ?? ""),
          content: input.content as PageDoc,
          page_id: page.status === "sent" ? String(input.id ?? "") || null : null,
        }
      : null,
    follow_ups: row.follow_up_draft_ids.flatMap((fid) => {
      const d = byId.get(fid);
      return d
        ? [{ id: d.id, operation: d.operation, confirmation: d.confirmation, status: status(d) }]
        : [];
    }),
    coverage: { sentence: row.coverage.sentence ?? "" },
    read_outside_text: row.read_outside_text,
    outside_text: outsideTextSentence(row.read_outside_text),
    dropped_lines: row.dropped_lines,
    model: { adapter: row.adapter, name: row.model_name, version: row.model_version },
  };
}

const atOf = (input: DraftInput): BriefAt => ({
  projectId: input.project_id,
  caseId: input.case_id,
  outlineId: input.outline_id,
  meetingId: input.meeting_id,
});

const draftCaseBrief = implement(contracts.draftCaseBrief, {
  scope: "project",
  async prepare(deps, caller, input) {
    refuseOffOwnPage(caller.channel);
    // A brief is a turn of the person's too: one of their three places while it is written (A-7).
    const release = reserveTurn(caller.actor.id);
    try {
      const prepared = await makeBrief(deps, caller, atOf(input), "person", {
        key: caller.idempotencyKey ?? null,
        id: caller.stream?.turnId,
        takeOver: false,
      });
      if (!prepared.made) return prepared;
      // Stored in a transaction of its own, so a brief that cannot be stored ends failed, its
      // Drafts set aside, as the job's does; the operation then reads it back.
      await whileBusy(() =>
        runAs(deps, caller, contracts.draftCaseBrief.name, (ctx) => storeBrief(ctx, prepared)),
      ).catch(async (error: unknown) => {
        await endBrief(deps, caller, prepared.briefId).catch(() => undefined);
        throw error;
      });
      return { ...prepared, made: null };
    } finally {
      release();
    }
  },
  // The brief is stored as it is drafted and answers its own retries (quality F-7).
  keyedByRun: true,
  retryWhenBusy: true,
  async handler(ctx, _input, prepared) {
    return storeBrief(ctx, prepared as Prepared) as Promise<NonNullable<Brief>>;
  },
});

const getCaseBrief = implement(contracts.getCaseBrief, {
  scope: "project",
  async handler(ctx, input) {
    refuseOffOwnPage(ctx.channel);
    const row = await one<BriefRow>(
      ctx.tx,
      sql`SELECT ${briefColumns} FROM case_briefs
           WHERE owner_actor_id = ${ctx.actor.id} AND status = 'ready' AND ${sameBrief(atOf(input))}
           ORDER BY made_at DESC, id DESC LIMIT 1`,
    );
    return {
      brief: row ? await shownBrief(ctx.tx, row) : null,
      drafting: await briefDrafting(ctx, atOf(input)),
    };
  },
});

/**
 * The caller's brief being drafted now (`get-case-brief`'s `drafting`). Their newest brief of the
 * same Case, Outline, and Meeting they asked for, whatever its status, answers while it drafts and
 * is in its time, as `failDead` judges, with its row id, the turn a stream follows: a newer brief
 * hides one whose process died at once. Else, for the case brief alone, a job that waits or runs.
 * The job, not its row, answers: a row its process left drafting would outlive the job's end.
 */
async function briefDrafting(ctx: OperationContext, at: BriefAt): Promise<Drafting> {
  const asked = await one<{ id: string; status: string; created_at: Date }>(
    ctx.tx,
    sql`SELECT id, status, created_at FROM case_briefs
         WHERE owner_actor_id = ${ctx.actor.id} AND trigger = 'person' AND ${sameBrief(at)}
         ORDER BY created_at DESC, id DESC LIMIT 1`,
  );
  if (
    asked?.status === "drafting" &&
    ctx.now.getTime() - asked.created_at.getTime() < IN_FLIGHT_TAKEOVER_MS
  )
    return { trigger: "person", follow_id: asked.id, started_at: asked.created_at.toISOString() };
  if (at.outlineId || at.meetingId) return null;
  return (await briefQueued(ctx, at.caseId)) ? { trigger: "transcript" } : null;
}

/** The job kind that drafts a brief after a transcript arrives (`caseBriefAfterTranscript`). */
export const BRIEF_JOB = "case-brief-after-transcript";

/** Whether a brief job for the caller on the Case waits or runs: queued, leased, or retrying. */
async function briefQueued(ctx: OperationContext, caseId: string): Promise<boolean> {
  const found = await one<{ queued: boolean }>(
    ctx.tx,
    sql`SELECT EXISTS (SELECT 1 FROM jobs j WHERE j.kind = ${BRIEF_JOB}
           AND j.completed_at IS NULL AND j.payload->>'case_id' = ${caseId}
           AND j.payload->>'actor_id' = ${ctx.actor.id}) AS queued`,
  );
  return found?.queued ?? false;
}

export const briefOperations = [draftCaseBrief, getCaseBrief];
