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
import { type DraftRow, standingsOf, statusOf, supersedeDrafts } from "../drafts/store.ts";
import { caseNotFound, invalid, notFound, notPermitted, refused, ServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { MEETING_AI_OFF, meetingsWithAiOff } from "../meetings/operations.ts";
import { runAs } from "../registry/context.ts";
import {
  type CallerContext,
  implement,
  type OperationContext,
  type ServiceDeps,
} from "../registry/definition.ts";
import { one, rows, type Tx, withSession } from "../session/index.ts";
import { jsonb, lockTx, uuidArray } from "../sql.ts";
import { type BriefMade, type BriefPlan, briefTask } from "./brief.ts";
import { assistantSetting, refuseUnlessServed } from "./enabled.ts";
import type { Execute } from "./reads.ts";
import { failure, runTurn, type TurnOutcome } from "./turn.ts";

/**
 * `draft-case-brief` and `get-case-brief` (ADR 0018, section 4; docs/api-surface.md, wave 6): the
 * assistant's turn is worked before the transaction opens, as the person on the assistant's channel,
 * and the transaction stores what it made in `case_briefs` with what it was made from, so a later
 * read says whether anything has changed since. The job a transcript sets off runs the same two
 * steps as the person who uploaded or linked the meeting (`makeBrief`, `storeBrief`).
 */

type DraftInput = z.output<typeof contracts.draftCaseBrief.input>;
type Brief = z.output<typeof contracts.getCaseBrief.output>["brief"];
type Trigger = "person" | "transcript";

/** What a brief is about: a Case, and the Outline it fills, the Meeting its minutes are of. */
interface BriefAt {
  projectId: string;
  caseId: string;
  outlineId?: string | undefined;
  meetingId?: string | undefined;
}

interface Prepared {
  at: BriefAt;
  trigger: Trigger;
  /** The meeting whose transcript set it off, for the job's brief. */
  sourceMeetingId: string | null;
  outcome: TurnOutcome;
  made: BriefMade;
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
 * Works the brief's turn as the person on the assistant's channel, before any transaction opens:
 * refused where the assistant does not serve them, or the Outline or the meeting is not the case's.
 */
export async function makeBrief(
  deps: ServiceDeps,
  execute: Execute,
  caller: CallerContext,
  at: BriefAt,
  trigger: Trigger,
  sourceMeetingId: string | null = null,
): Promise<Prepared> {
  const plan = await withSession(deps.db, caller.session, async (tx) => {
    refuseUnlessServed(await assistantSetting(tx, deps, caller.session.organizationId));
    return planOf(tx, deps, caller.session, at, deps.clock.now());
  });
  const task = briefTask(plan);
  const { idempotencyKey: _key, ...person } = caller;
  const outcome = await runTurn({
    deps,
    execute,
    caller: { ...person, channel: "assistant", turn: { personText: "", readOutsideText: false } },
    scope: { kind: "case", projectId: at.projectId, caseId: at.caseId },
    history: [],
    text: "",
    task,
  });
  if (outcome.ended) {
    // A brief that did not finish is not stored, so the Drafts it made are set aside, never left
    // open with no brief naming them (quality F-7).
    await setAside(deps, caller, madeBy(task.made));
    if (outcome.ended.how === "stopped")
      throw new ServiceError("unavailable", "You stopped the assistant. Nothing was kept.");
    failure(outcome.ended.error);
  }
  return { at, trigger, sourceMeetingId, outcome, made: task.made };
}

/** The Drafts a brief made: its page's and its follow-ups'. */
export const madeBy = (made: BriefMade): string[] =>
  [made.draftId, ...made.followUps].filter((id): id is string => id !== null);

/** Sets the Drafts aside as the person, each told as superseded: a brief that was not stored. */
const setAside = (deps: ServiceDeps, caller: CallerContext, ids: string[]) =>
  ids.length
    ? runAs(deps, caller, "draft-case-brief", (ctx) => supersedeDrafts(ctx, ids))
    : Promise.resolve();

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
  created_at: Date;
}

const briefColumns = sql`id, case_id, outline_id, meeting_id, source_meeting_id, trigger, draft_id, follow_up_draft_ids,
  basis_hash, coverage, read_outside_text, dropped_lines, adapter, model_name, model_version, created_at`;

/** The same brief as its newest: one owner, Case, Outline, and Meeting. */
const sameBrief = (at: BriefAt) =>
  sql`case_id = ${at.caseId} AND outline_id IS NOT DISTINCT FROM ${at.outlineId ?? null}
      AND meeting_id IS NOT DISTINCT FROM ${at.meetingId ?? null}::uuid`;

/** Sets aside the open Drafts of the briefs a newer one replaces, each told as superseded. */
async function supersedeEarlier(ctx: OperationContext, at: BriefAt) {
  const [earlier] = await rows<{ ids: string[] }>(
    ctx.tx,
    sql`SELECT coalesce(array_agg(x), '{}') AS ids FROM case_briefs b,
               unnest(array_append(b.follow_up_draft_ids, b.draft_id)) x
         WHERE b.owner_actor_id = ${ctx.actor.id} AND ${sameBrief(at)} AND x IS NOT NULL`,
  );
  await supersedeDrafts(ctx, earlier?.ids ?? []);
}

/**
 * Stores the brief the turn made, as the person, with what it was made from. One brief of a Case,
 * Outline, and Meeting is stored for a person at a time (wave 6 fix phase, F8), so a second that
 * finished alongside sees the first and sets it aside.
 */
export async function storeBrief(ctx: OperationContext, prepared: Prepared): Promise<Brief> {
  const { at, trigger, outcome, made } = prepared;
  await lockTx(ctx.tx, "brief", `${ctx.actor.id}:${at.caseId}`);
  await supersedeEarlier(ctx, at);
  const { basis, hash } = await basisOf(ctx.tx, at.caseId);
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO case_briefs (id, organization_id, project_id, case_id, owner_actor_id, outline_id,
          meeting_id, trigger, draft_id, follow_up_draft_ids, basis, basis_hash, coverage,
          read_outside_text, dropped_lines, adapter, model_name, model_version, created_at, created_by_actor_id,
          source_meeting_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${at.projectId}, ${at.caseId}, ${ctx.actor.id},
          ${at.outlineId ?? null}, ${at.meetingId ?? null}, ${trigger}, ${made.draftId},
          ${uuidArray(made.followUps)}, ${jsonb(basis)}, ${hash},
          ${jsonb({ sentence: outcome.coverage.sentence, read: outcome.coverage.read })},
          ${outcome.readOutsideText}, ${made.dropped}, ${outcome.model.adapter},
          ${outcome.model.name}, ${outcome.model.version}, ${ctx.now}, ${ctx.actor.id},
          ${prepared.sourceMeetingId})`,
  );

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
  const row = await one<BriefRow>(
    ctx.tx,
    sql`SELECT ${briefColumns} FROM case_briefs WHERE id = ${id}`,
  );
  return shownBrief(ctx.tx, row as BriefRow);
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
  const stood = await standingsOf(tx, drafts);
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
    made_at: row.created_at.toISOString(),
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

const ONLY_HERE = "Only you can ask the assistant, in OfRecord.";

const atOf = (input: DraftInput): BriefAt => ({
  projectId: input.project_id,
  caseId: input.case_id,
  outlineId: input.outline_id,
  meetingId: input.meeting_id,
});

const draftCaseBrief = implement(contracts.draftCaseBrief, {
  scope: "project",
  async prepare(deps, caller, input) {
    if (caller.channel !== "web") throw notPermitted(ONLY_HERE);
    const execute = (deps as ServiceDeps & { registryCall?: Execute }).registryCall;
    if (!execute) throw new Error("The assistant needs the registry to call.");
    return makeBrief(deps, execute, caller, atOf(input), "person");
  },
  retryWhenBusy: true,
  async handler(ctx, _input, prepared) {
    return storeBrief(ctx, prepared as Prepared) as Promise<NonNullable<Brief>>;
  },
});

const getCaseBrief = implement(contracts.getCaseBrief, {
  scope: "project",
  async handler(ctx, input) {
    if (ctx.channel !== "web") throw notPermitted(ONLY_HERE);
    const row = await one<BriefRow>(
      ctx.tx,
      sql`SELECT ${briefColumns} FROM case_briefs
           WHERE owner_actor_id = ${ctx.actor.id} AND ${sameBrief(atOf(input))}
           ORDER BY created_at DESC, id DESC LIMIT 1`,
    );
    return {
      brief: row ? await shownBrief(ctx.tx, row) : null,
      drafting: input.outline_id ? false : await briefQueued(ctx, input.case_id),
    };
  },
});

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
