import { uuidv7 } from "@ofrecord/db/ids";
import { type HistoryEntry, isPending, type Result, storedStatus } from "@ofrecord/engine";
import type {
  ActorKind,
  Channel,
  Evaluation,
  StoredReturnAsk,
  TypeSource,
} from "@ofrecord/schemas";
import { signInFactorsOf } from "@ofrecord/schemas/identification";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { decidingRequirementIds } from "../checks/ceiling.ts";
import type { Held } from "../checks/hold.ts";
import { checksOfType } from "../checks/sources.ts";
import { versionChecks } from "../checks/upload-job.ts";
import type { OutboundEvent } from "../events.ts";
import { doneCaseGroup } from "../inbox/state.ts";
import { deadline } from "../jobs/kinds/deadline.ts";
import { continueReminders, scheduleReminders } from "../jobs/kinds/reminder.ts";
import { enqueueAll } from "../jobs/queue.ts";
import { noticeDecided } from "../notifications/follow.ts";
import { noticeOpenedAssignments, type Returning } from "../notifications/index.ts";
import { noticeParticipantResults } from "../notifications/participant-results.ts";
import { referencesOfText } from "../pages/references.ts";
import type { CallerContext, OperationContext } from "../registry/definition.ts";
import { type Scope, scopeOf } from "../scope.ts";
import { serialize } from "../serialize.ts";
import { exactlyOne, rows, type Tx } from "../session/index.ts";
import { jsonb, textArray, uuidArray } from "../sql.ts";
import { RequirementCatalog } from "./catalog.ts";
import { withHistorySentences } from "./history-names.ts";
import { identificationOf, restsOnSignIn } from "./identification.ts";
import type { LoadedCase } from "./load-state.ts";
import {
  assignmentEvents,
  type Reconciled,
  type ReconcileInput,
  reconcileAssignments,
} from "./projections.ts";
import { historyColumns } from "./rows.ts";
import { writeUnattended } from "./unattended.ts";

export interface PersistInput {
  ctx: OperationContext;
  loaded: Pick<LoadedCase, "row" | "projectId" | "requirementRowIds">;
  result: Result;
  /** The history row's id, minted before the engine ran so the rows it creates can name it. */
  historyId: string;
  /** For `set-fact`, the value row's id, minted beforehand. */
  attributeValueId?: string;
  processVersionId: string;
  /** `case_history.command`: the registry name with underscores. */
  command: string;
  idempotencyKey?: string;
  /**
   * The entry's instant, from `entryInstant` once the Case is locked, and the one the engine ran
   * with: the history row, the Decision, the Case's end, the rows' timestamps, and the events all
   * record it, so a live read and a read as of it agree.
   */
  now: Date;
  /** Rows the command writes beside the engine's once its entry exists, such as `set-fact`'s value. */
  afterPersist?(ctx: OperationContext, historyId: string): Promise<void>;
  /** Hears what a decision did to the decider's Inbox row of the case (review R2-S4). */
  onInbox?(outcome: "done" | "read"): void;
  /** What a submit rested on (A): its `require` Check runs and the reasons it carried past them. */
  checks?: Held | undefined;
  /** The asks a Return carries (A). */
  asks?: StoredReturnAsk[];
  /** Where an uploaded file's document type came from, on its Evidence (wave 7). */
  typeSource?: TypeSourceOf | undefined;
}

/** Where an uploaded file's document type came from, and the Check run that proposed it (wave 7). */
export interface TypeSourceOf {
  source: TypeSource;
  checkRunId: string | null;
  /** The upload the file was reserved as, which runs over it before it bound name. */
  uploadId?: string | undefined;
}

interface Writer {
  tx: Tx;
  scope: Scope;
  channel: Channel;
  caseId: string;
  projectId: string;
  historyId: string;
  rowIdOf(requirementId: string | undefined): string | null;
}

/**
 * Persists what the engine decided, in the order the keys allow (docs/data-model.md, History and
 * Decisions): the history row first, then the Requirement rows it names, then the Decision,
 * Evidence, supersessions, the Case's end, and the Assignments, reconciled as a projection repair
 * reconciles them, with their notices; then the command's own rows, and the entry's events are
 * queued for the transaction to write last. Answers the history row's transaction id.
 */
export async function persistResult(input: PersistInput): Promise<string> {
  const { ctx, loaded, result } = input;
  const sequence = result.state.lastSequence;
  // Requirement rows that do not exist yet get their ids now: the history row may name one.
  const requirementRowIds = new Map(loaded.requirementRowIds);
  for (const r of result.after.requirements) {
    if (!requirementRowIds.has(r.id)) requirementRowIds.set(r.id, uuidv7());
  }
  const w: Writer = {
    tx: ctx.tx,
    scope: { ...scopeOf(ctx), now: input.now },
    channel: ctx.channel,
    caseId: loaded.row.id,
    projectId: loaded.projectId,
    historyId: input.historyId,
    rowIdOf: (requirementId) =>
      requirementId ? (requirementRowIds.get(requirementId) ?? null) : null,
  };

  const xid = await insertHistory(w, input, result.entry, sequence);
  await auditChecks(w, input, result.decision);
  // Runs the submit rested on that were asked before the Case existed (a new case's files, wave 7)
  // join it, as a start's intake runs do, so its readers read them.
  if (input.checks?.counted.length)
    await w.tx.execute(
      sql`UPDATE check_runs SET case_id = ${w.caseId}
           WHERE id = ANY(${uuidArray(input.checks.counted)}) AND case_id IS NULL AND created_by_actor_id = ${w.scope.actorId}`,
    );
  const deciding = await decidingRequirementIds(ctx, result.state.definition);
  await upsertCaseRequirements(
    w,
    result,
    result.after,
    loaded.requirementRowIds,
    requirementRowIds,
  );
  if (result.decision)
    await insertDecision(w, result, ctx, {
      checkRunIds: result.decision.authority === "check" ? (input.checks?.runIds ?? []) : [],
      asks: input.asks ?? [],
    });
  if (result.evidence) await insertEvidence(w, result, result.evidence, deciding, input.typeSource);
  if (result.supersededDecisionIds.length) {
    await w.tx.execute(
      sql`UPDATE decisions SET superseded_by_history_id = ${w.historyId}
           WHERE id = ANY(${uuidArray(result.supersededDecisionIds)}) AND superseded_by_history_id IS NULL`,
    );
  }
  await updateCaseRow(w, loaded.row.process_version_id, input.processVersionId, result);
  const reconcile: ReconcileInput = {
    caseId: w.caseId,
    projectId: w.projectId,
    rowIdOf: w.rowIdOf,
    desired: result.assignments,
    evaluation: result.after,
    reassigned: result.reassigned,
    ...(result.entry.detail.uninstalled
      ? { cancelledActors: [result.entry.detail.uninstalled.actor_id] }
      : {}),
    historyId: w.historyId,
  };
  const done = await reconcileAssignments(w.tx, w.scope, reconcile);
  // Whether no one can act on each requirement now, the engine's verdict (CL-1).
  await writeUnattended(ctx, w.scope, {
    caseId: w.caseId,
    projectId: w.projectId,
    evaluation: result.after,
    at: input.now,
  });
  const aside = steppedAside(result.entry, w.scope.actorId);
  await noticeOpenedAssignments(w.tx, w.scope, {
    projectId: w.projectId,
    caseId: w.caseId,
    opened: done.opened,
    ...(aside ? { asideBy: aside } : {}),
    state: result.state,
    before: result.before,
    after: result.after,
    returning: returningOf(result.decision, result.state.changes),
    skipActorId: w.scope.actorId,
    sendAfterOf: heldWhile(result.after, deciding, input.now),
  });
  await scheduleReminders(w, w.scope, {
    caseId: w.caseId,
    projectId: w.projectId,
    state: result.state,
    evaluation: result.after,
    opened: done.opened,
  });
  await continueReminders(w, w.scope, {
    caseId: w.caseId,
    projectId: w.projectId,
    state: result.state,
    before: result.before,
    after: result.after,
    opened: done.opened,
  });
  if (result.decision) await afterDecision(w, input, result, result.decision);
  await enqueueAll(w.tx, w.scope, [
    ...decideAfter(w, result, deciding),
    ...openings(w, result.timers),
  ]);
  await deadline.enqueueAll(w.tx, w.scope, deadlinePayloads(w, result.timers), {
    runAt: (p) => new Date(p.due_at),
  });
  await input.afterPersist?.({ ...ctx, now: input.now }, input.historyId);
  ctx.emit(await caseEvents(w, input, result, done, reconcile));
  return xid;
}

/**
 * A Decision's notices: its followers', the decider's own Inbox row, whose outcome `onInbox` hears,
 * and a participant's receipt for what they sent and their result once it is accepted (wave 7, O21).
 */
async function afterDecision(
  w: Writer,
  input: PersistInput,
  result: Result,
  decision: NonNullable<Result["decision"]>,
): Promise<void> {
  const inbox = await noticeDecision(w, result, input.ctx.actor.kind);
  if (inbox) input.onInbox?.(inbox);
  await noticeParticipantResults(w.tx, w.scope, {
    projectId: w.projectId,
    caseId: w.caseId,
    decision,
    state: result.state,
    after: result.after,
  });
}

/** The Requirement a Decision is about, as it stood before it or, newly added, after. */
const decidedRequirement = (out: Result, requirementId: string) =>
  out.before.requirements.find((r) => r.id === requirementId) ??
  out.after.requirements.find((r) => r.id === requirementId);

/**
 * Tells the Case's followers of the Decision, in their inbox, and marks the decider's own group of
 * the Case Done: they have just acted on what it asked (ADR 0012; wave 7, daily walkthrough D-12).
 * An External Participant has no inbox, and acts under the System's session, which may write no
 * row of theirs (2).
 */
async function noticeDecision(
  w: Writer,
  out: Result,
  kind: ActorKind,
): Promise<"done" | "read" | undefined> {
  const d = out.decision as NonNullable<Result["decision"]>;
  let inbox: "done" | "read" | undefined;
  if (kind !== "external_participant") {
    // Whether anything on the case still waits on the decider once this decision is made: another
    // requirement theirs, or one of a pool they are in (review B2).
    const me = w.scope.actorId;
    const stillAsked = out.after.requirements.some((r) => r.waitingOn.includes(me));
    inbox = await doneCaseGroup(w.tx, w.scope, w.caseId, stillAsked);
  }
  await noticeDecided(w.tx, w.scope, {
    projectId: w.projectId,
    caseId: w.caseId,
    decisionId: d.id,
    byActorId: d.actorId,
    requirementId: d.requirementId,
    requirementName: decidedRequirement(out, d.requirementId)?.name ?? d.requirementId,
    outcome: d.outcome,
  });
  return inbox;
}

/**
 * Whoever stepped aside by this entry, who leaves it with the others it asked, so they are told at
 * once (wave 7, outside O25): a reassignment by eligibility that no longer names its actor.
 */
function steppedAside(entry: Result["entry"], actorId: string): string | undefined {
  const asked = entry.detail.reassignment?.actor_ids;
  return entry.authority === "eligibility" && asked && !asked.includes(actorId)
    ? actorId
    : undefined;
}

/** The Return a Decision recorded: who, why, from which Requirement, and what it reopened. */
function returningOf(
  decision: Result["decision"],
  changes: Result["state"]["changes"],
): Returning | undefined {
  if (decision?.effect !== "returns") return undefined;
  const requirementIds = changes.flatMap((c) =>
    c.kind === "returned" && c.decisionId === decision.id ? [c.requirementId] : [],
  );
  if (requirementIds.length === 0) return undefined;
  return {
    byActorId: decision.deciderId,
    ...(decision.rationale ? { rationale: decision.rationale } : {}),
    fromRequirementId: decision.requirementId,
    requirementIds,
  };
}

/**
 * `check.overridden` for each reason a submit carried past a held Check, `separation.bypassed` for
 * an Organization owner's act past separation of duties, and `check.decided` for a Check's Decision
 * with its runs (docs/security.md), here since this is the one writer of every command's history
 * entry.
 */
async function auditChecks(
  w: Writer,
  input: PersistInput,
  decision: Result["decision"],
): Promise<void> {
  const about = { actorId: w.scope.actorId, channel: w.channel, subjectKind: "case" };
  for (const o of input.checks?.overrides ?? [])
    await audit(w.tx, w.scope, {
      kind: "check.overridden",
      ...about,
      subjectId: w.caseId,
      // A submit past a held check on one's own case is what "acted on their own item" finds
      // (owner, 22 October).
      affected: { caseStarterOf: w.caseId },
      detail: { command: input.command, history_id: w.historyId, ...o },
    });
  // An Organization owner's waiver, removal, or override past separation of duties, as GitHub
  // logs a bypass of a branch rule (docs/case-model.md, Authority).
  const bypassed = input.result.entry.detail.separation_bypassed;
  if (bypassed)
    await audit(w.tx, w.scope, {
      kind: "separation.bypassed",
      ...about,
      subjectId: w.caseId,
      affected: { caseStarterOf: w.caseId },
      detail: {
        command: input.command,
        history_id: w.historyId,
        requirement_id: input.result.entry.requirementId,
        decided_requirement_id: bypassed.requirement_id,
      },
    });
  // A Check's Decision names the runs it rests on (A).
  if (decision?.authority === "check")
    await audit(w.tx, w.scope, {
      kind: "check.decided",
      ...about,
      subjectId: w.caseId,
      detail: {
        history_id: w.historyId,
        decision_id: decision?.id,
        requirement_id: input.result.entry.requirementId,
        check_run_ids: input.checks?.runIds,
      },
    });
}

/**
 * How long an Assignment's notice waits on a Requirement a Check could decide now, so a Check that
 * decides first drops it (docs/assisted-submission.md, Deciding).
 */
const CHECK_NOTICE_HOLD_MS = 120_000;

/**
 * When each Requirement's notices may go: two minutes on where a Check could decide it now, being
 * pending with its required Evidence complete and a Check on it at `decide` in force.
 */
const heldWhile =
  (after: Evaluation, deciding: ReadonlySet<string>, now: Date) => (requirementId: string) => {
    const r = after.requirements.find((x) => x.id === requirementId);
    return r && deciding.has(r.id) && isPending(r.status) && !r.evidence.missing.length
      ? new Date(now.getTime() + CHECK_NOTICE_HOLD_MS)
      : undefined;
  };

/**
 * The decide job for each Requirement a Check may decide that this entry bound Evidence toward or
 * moved to open or needs reconfirmation, keyed by the entry, so it runs once per entry
 * (docs/assisted-submission.md, Deciding).
 */
function decideAfter(w: Writer, result: Result, deciding: ReadonlySet<string>) {
  const was = new Map(result.before.requirements.map((r) => [r.id, r.status]));
  return result.after.requirements
    .filter(
      (r) =>
        deciding.has(r.id) &&
        ((isPending(r.status) && was.get(r.id) !== r.status) ||
          r.id === result.evidence?.requirementId),
    )
    .map((r) => ({
      kind: "decide-checks",
      payload: {
        project_id: w.projectId,
        case_id: w.caseId,
        requirement_id: r.id,
        history_id: w.historyId,
      },
      key: `decide-checks:${w.caseId}:${r.id}:${w.historyId}`,
    }));
}

/** The `deadline` job for each wake-up call the engine's result asks for (docs/case-model.md, Execution core). */
const deadlinePayloads = (w: Writer, timers: Result["timers"]) =>
  timers.flatMap(({ kind, requirementId, at }) => {
    const row = w.rowIdOf(requirementId);
    return row && kind !== "opens"
      ? [{ case_id: w.caseId, case_requirement_id: row, kind, due_at: at.toISOString() }]
      : [];
  });

/**
 * An opening day's wake-up call (2): a re-evaluation as the clock stands, which records the
 * opening, enqueued by name as `decide-checks` is, since that kind writes through this module.
 */
const openings = (w: Writer, timers: Result["timers"]) =>
  timers.flatMap((t) =>
    t.kind === "opens"
      ? [
          {
            kind: "reevaluate-case",
            payload: { case_id: w.caseId, changed: [] },
            runAt: t.at,
            key: `opens:${w.caseId}:${t.requirementId}:${t.at.toISOString()}`,
          },
        ]
      : [],
  );

/** An entry's detail with how it was asked: a card press, the rule an outside client acted under, or the Draft sent. */
const detailOf = (
  detail: HistoryEntry["detail"],
  ctx: Pick<PersistInput["ctx"], "chat" | "permission" | "draft">,
) => ({
  ...detail,
  ...(ctx.chat ? { chat: ctx.chat } : {}),
  ...(ctx.permission ? { permission: ctx.permission } : {}),
  ...(ctx.draft ? { draft: ctx.draft } : {}),
});

async function insertHistory(
  w: Writer,
  input: PersistInput,
  entry: HistoryEntry,
  sequence: number,
): Promise<string> {
  const { xid } = await exactlyOne<{ xid: string }>(
    w.tx,
    sql`INSERT INTO case_history (id, organization_id, project_id, case_id, process_version_id, sequence, command, case_requirement_id, attribute_value_id,
          actor_id, authority, on_behalf_of_actor_id, channel, reason, enforcement, requirement_statuses_before, requirement_statuses_after,
          milestones_before, milestones_after, evidence_ids, policy_version_ids, occurred_at, idempotency_key, detail,
          check_run_ids, check_overrides, subject_actor_id, created_by_actor_id)
        VALUES (${w.historyId}, ${w.scope.organizationId}, ${w.projectId}, ${w.caseId}, ${input.processVersionId}, ${sequence}, ${input.command},
          ${w.rowIdOf(entry.requirementId)}, ${input.attributeValueId ?? null},
          ${w.scope.actorId}, ${entry.authority}, ${entry.onBehalfOf ?? null}, ${w.channel}, ${entry.reason ?? null}, ${entry.enforcement ?? null},
          ${jsonb(entry.requirementStatusesBefore)}, ${jsonb(entry.requirementStatusesAfter)},
          ${textArray(entry.milestonesBefore)}, ${textArray(entry.milestonesAfter)}, ${uuidArray(entry.evidenceIds)}, ${uuidArray(entry.policyVersionIds)},
          ${w.scope.now}, ${input.idempotencyKey ?? null}, ${jsonb(detailOf(entry.detail, input.ctx))},
          ${uuidArray(input.checks?.counted ?? [])}, ${jsonb(input.checks?.overrides ?? [])}, ${input.ctx.session.actorId}, ${w.scope.actorId})
        RETURNING xid`,
    "history entry",
  );
  return xid;
}

/**
 * One `case_requirements` row per Requirement the evaluation knows, with the stored status: new
 * rows inserted in one statement, the rest updated in another where they differ. A row is closed by this
 * entry when it leaves `open` or `not_applicable`, and keeps the entry that closed it otherwise.
 */
async function upsertCaseRequirements(
  w: Writer,
  result: Result,
  after: Evaluation,
  existing: ReadonlyMap<string, string>,
  requirementRowIds: Map<string, string>,
): Promise<void> {
  const catalog = RequirementCatalog.of(result.state.definition, result.state.changes);
  const wanted = after.requirements.map((r) => ({
    id: requirementRowIds.get(r.id) as string,
    requirement_id: r.id,
    kind: r.kind,
    enforcement: r.enforcement,
    status: storedStatus(r.status),
    awaiting: r.status === "needs_reconfirmation",
    origin: r.origin,
    spec: r.origin === "definition" ? null : (catalog.changedSpec(r.id) ?? null),
    opened_at: result.state.openedAt[r.id] ?? null,
    due_at: r.dueAt ?? null,
    name: r.name,
    paused_at: r.pausedSince ?? null,
  }));
  const inserts = wanted.filter((r) => !existing.has(r.requirement_id));
  if (inserts.length) {
    await w.tx.execute(
      sql`INSERT INTO case_requirements (id, organization_id, project_id, case_id, requirement_id, kind, enforcement, status, awaiting_reconfirmation, origin, spec, opened_at, due_at, name, paused_at, created_by_history_id, closed_by_history_id, created_by_actor_id)
          SELECT n.id, ${w.scope.organizationId}::uuid, ${w.projectId}::uuid, ${w.caseId}::uuid, n.requirement_id, n.kind, n.enforcement, n.status, n.awaiting, n.origin, n.spec, n.opened_at, n.due_at, n.name, n.paused_at, ${w.historyId}::uuid,
                 CASE WHEN n.status IN ('open', 'not_applicable') THEN NULL ELSE ${w.historyId}::uuid END, ${w.scope.actorId}::uuid
            FROM jsonb_to_recordset(${jsonb(inserts)}) AS n(id uuid, requirement_id text, kind text, enforcement text, status text, awaiting boolean, origin text, spec jsonb, opened_at timestamptz, due_at timestamptz, name text, paused_at timestamptz)`,
    );
  }
  const updates = wanted.filter((r) => existing.has(r.requirement_id));
  if (updates.length === 0) return;
  await w.tx.execute(
    sql`UPDATE case_requirements cr
           SET status = u.status, awaiting_reconfirmation = u.awaiting, enforcement = u.enforcement, kind = u.kind, origin = u.origin,
               spec = COALESCE(u.spec, cr.spec), opened_at = u.opened_at, due_at = u.due_at, name = u.name, paused_at = u.paused_at,
               closed_by_history_id = CASE WHEN u.status IN ('open', 'not_applicable') THEN NULL
                 WHEN cr.status IN ('open', 'not_applicable') OR cr.closed_by_history_id IS NULL THEN ${w.historyId}::uuid
                 ELSE cr.closed_by_history_id END
          FROM jsonb_to_recordset(${jsonb(updates)}) AS u(id uuid, status text, awaiting boolean, enforcement text, kind text, origin text, spec jsonb, opened_at timestamptz, due_at timestamptz, name text, paused_at timestamptz)
         WHERE cr.id = u.id
           AND ((cr.status, cr.awaiting_reconfirmation, cr.enforcement, cr.kind, cr.origin, cr.opened_at, cr.due_at, cr.name, cr.paused_at, cr.closed_by_history_id IS NULL)
                  IS DISTINCT FROM (u.status, u.awaiting, u.enforcement, u.kind, u.origin, u.opened_at, u.due_at, u.name, u.paused_at, u.status IN ('open', 'not_applicable'))
                OR (u.spec IS NOT NULL AND cr.spec IS DISTINCT FROM u.spec))`,
  );
}

async function insertDecision(
  w: Writer,
  out: Result,
  caller: Pick<CallerContext, "actor" | "channel" | "magicLink" | "chat" | "signIn">,
  { checkRunIds, asks }: { checkRunIds: string[]; asks: StoredReturnAsk[] },
): Promise<void> {
  const d = out.decision as NonNullable<Result["decision"]>;
  const actor = caller.actor;
  const requirement = decidedRequirement(out, d.requirementId);
  // How the person was identified, and the issuer of the sign-in it rests on (docs/security.md).
  const method = identificationOf(caller);
  const provider = restsOnSignIn(method)
    ? sql`(SELECT m.idp_issuer FROM members m WHERE m.actor_id = ${actor.id})`
    : sql`NULL`;
  // What the provider said of that sign-in, for a method that rests on the session's own sign-in.
  const signIn =
    method === "signed_in" || method === "email_link_signed_in" ? caller.signIn : undefined;
  // An External Participant's snapshot is their name alone; the Audit package shows their Party (2).
  await w.tx.execute(
    sql`INSERT INTO decisions (id, organization_id, project_id, case_id, case_requirement_id, history_id, requirement_name_snapshot, outcome, effect,
          actor_id, actor_display_name_snapshot, authority, on_behalf_of_actor_id, channel, rationale, evidence_ids, policy_version_ids, due_at_snapshot,
          reconfirms_decision_id, check_run_ids, asks, identification_method, identity_provider,
          sign_in_methods, sign_in_context_class, signed_in_at, sign_in_factors, occurred_at, created_by_actor_id)
        VALUES (${d.id}, ${w.scope.organizationId}, ${w.projectId}, ${w.caseId}, ${w.rowIdOf(d.requirementId)}, ${w.historyId}, ${requirement?.name ?? d.requirementId}, ${d.outcome}, ${d.effect},
          ${d.actorId}, ${(actor.kind !== "external_participant" && out.state.names.actors[d.actorId]) || actor.displayName}, ${d.authority}, ${d.deciderId === d.actorId ? null : d.deciderId}, ${w.channel},
          ${d.rationale ?? null}, ${uuidArray(d.evidenceIds)}, ${uuidArray(d.policyVersionIds)}, ${d.dueAt ?? null}, ${d.reconfirmsDecisionId ?? null},
          ${uuidArray(checkRunIds)}, ${jsonb(asks)}, ${method}, ${provider},
          ${signIn?.methods ? textArray(signIn.methods) : null}, ${signIn?.contextClass ?? null}, ${signIn?.at ?? null},
          ${signIn ? signInFactorsOf({ methods: signIn.methods, contextClass: signIn.contextClass }) : null},
          ${w.scope.now}, ${w.scope.actorId})`,
  );
  // A reason's cite links are its references, written with it (ADR 0016, section 2).
  if (d.rationale)
    await referencesOfText(
      { tx: w.tx, organizationId: w.scope.organizationId, now: w.scope.now },
      {
        kind: "case_history",
        id: w.historyId,
        projectId: w.projectId,
        caseId: w.caseId,
        recordId: null,
      },
      d.rationale,
      "rationale",
    );
}

async function insertEvidence(
  w: Writer,
  { supersedesEvidenceId, state }: Result,
  item: NonNullable<Result["evidence"]>,
  deciding: ReadonlySet<string>,
  typeSource: TypeSourceOf | undefined,
): Promise<void> {
  await w.tx.execute(
    sql`INSERT INTO evidence (id, organization_id, project_id, case_id, case_requirement_id, kind, document_version_id, document_id, form_response_id, role, supersedes_evidence_id, type_source, type_check_run_id, upload_id, channel, history_id, created_at, created_by_actor_id)
        VALUES (${item.id}, ${w.scope.organizationId}, ${w.projectId}, ${w.caseId}, ${w.rowIdOf(item.requirementId)}, ${item.kind}, ${item.documentVersionId ?? null},
                (SELECT document_id FROM document_versions WHERE id = ${item.documentVersionId ?? null}::uuid), ${item.formResponseId ?? null},
                ${item.role ?? null}, ${supersedesEvidenceId ?? null}, ${typeSource?.source ?? null}, ${typeSource?.checkRunId ?? null}, ${typeSource?.uploadId ?? null},
                ${w.channel}, ${w.historyId}, ${w.scope.now}, ${w.scope.actorId})`,
  );
  // A file of a type with Checks is checked by a job in every channel (quality J-3): one that ran
  // its Checks already, as the emailed page and a submit do, finds its runs stored and asks the
  // model again only for one that did not answer. A Requirement a Check may decide has its own job,
  // which checks the types it asks for.
  const type = item.documentTypeSlug ?? "";
  const asked = state.definition.requirements
    .find((r) => r.id === item.requirementId && deciding.has(r.id))
    ?.requires?.documents?.some((d) => d.type === type);
  const version = asked ? undefined : item.documentVersionId;
  if (version && checksOfType(state.definition, type).length)
    await versionChecks.enqueue(w.tx, w.scope, {
      project_id: w.projectId,
      case_id: w.caseId,
      document_version_id: version,
    });
}

async function updateCaseRow(
  w: Writer,
  currentVersionId: string,
  processVersionId: string,
  { ended, entry }: Pick<Result, "ended" | "entry">,
): Promise<void> {
  if (processVersionId !== currentVersionId) {
    await w.tx.execute(
      sql`UPDATE cases SET process_version_id = ${processVersionId} WHERE id = ${w.caseId}`,
    );
  }
  if (ended) {
    await w.tx.execute(
      sql`UPDATE cases SET final_state = ${ended.state}, ended_at = ${w.scope.now} WHERE id = ${w.caseId} AND final_state IS NULL`,
    );
  } else if (entry.command === "reopen_case") {
    await w.tx.execute(
      sql`UPDATE cases SET final_state = NULL, ended_at = NULL WHERE id = ${w.caseId}`,
    );
  }
  // The calendar the Case counts in now; its history keeps each one before (load-state.ts).
  const recount = entry.detail.calendar;
  if (recount)
    await w.tx.execute(
      sql`UPDATE cases SET calendar = ${recount.to ? jsonb(recount.to) : null} WHERE id = ${w.caseId}`,
    );
}

/** The entry's events, each at the entry's instant, its own first, named as `get-case-history` reads it. */
async function caseEvents(
  w: Writer,
  input: PersistInput,
  out: Result,
  assignments: Reconciled,
  reconcile: ReconcileInput,
): Promise<OutboundEvent[]> {
  // The entry as `get-case-history` reads it, naming everyone, so the payload is the read.
  const [entry] = await withHistorySentences(
    input.ctx,
    w.caseId,
    await rows<Parameters<typeof withHistorySentences>[2][number]>(
      w.tx,
      sql`SELECT ${historyColumns} FROM case_history h LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id WHERE h.id = ${w.historyId}`,
    ),
    undefined,
    { known: { versionId: input.processVersionId, state: out.state } },
  );
  const ofCase = (
    type: OutboundEvent["type"],
    subjectId: string,
    payload: Record<string, unknown>,
  ) => ({ type, subjectId, projectId: w.projectId, caseId: w.caseId, payload }) as const;
  const events: OutboundEvent[] = [
    ofCase("case.command_applied", w.caseId, serialize(entry) as Record<string, unknown>),
  ];
  if (out.evidence) {
    events.push(
      ofCase("evidence.added", out.evidence.id, {
        evidence_id: out.evidence.id,
        case_id: w.caseId,
        requirement_id: out.evidence.requirementId ?? null,
        kind: out.evidence.kind,
      }),
    );
  }
  for (const e of out.events) {
    // A Requirement's change names its row; every other derived event names the Case.
    const row =
      e.type === "case.requirement_changed" ? w.rowIdOf(e.payload.requirement_id as string) : null;
    events.push(ofCase(e.type, row ?? w.caseId, e.payload));
  }
  events.push(...assignmentEvents(assignments, reconcile));
  return events.map((e) => ({ ...e, at: w.scope.now }));
}
