import { uuidv7 } from "@ofrecord/db/ids";
import { outsideTextSentence } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/assistant";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { inFlight, invalid, notFound, ServiceError, whileBusy } from "../errors.ts";
import { citationStandings, targetKey } from "../pages/targets.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { runAs } from "../registry/context.ts";
import {
  type CallerContext,
  implement,
  type OperationContext,
  type RegistryDeps,
  type ServiceDeps,
} from "../registry/definition.ts";
import { IN_FLIGHT_TAKEOVER_MS, requestHash } from "../registry/idempotency.ts";
import { one, rows, withSession } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { assistantSetting, refuseOffOwnPage, refuseUnlessServed } from "./enabled.ts";
import { type KeepWrite, requirementRowsOf } from "./reads.ts";
import { reserveTurn } from "./running.ts";
import { draftReason, pageSelection } from "./tasks.ts";
import { changedAnything, endingOf, runTurn, type TurnOutcome, type TurnScope } from "./turn.ts";

/**
 * The assistant's operations (ADR 0013, section 2; docs/api-surface.md, wave 6), only from the
 * person's own session in OfRecord. A conversation and its turns are their owner's alone, which
 * row-level security holds. `ask-assistant` stores the person's words and a `running` answer before
 * its first round, keyed by the request's idempotency key, as OpenAI stores a run before its steps;
 * each read and write is then its own registry call as the person, and each write names itself on
 * the running answer in its own commit, so no act or Draft outlives a turn that lists it. The turn
 * ends with one update, `completed`, `stopped`, or `failed`, and every ending is answered 200. A
 * retry with the key answers `in_flight` while the turn runs and its stored answer once it ended,
 * never running it again (quality F-1).
 */

type AskInput = z.output<typeof contracts.askAssistant.input>;
type Turn = z.output<typeof contracts.getConversation.output>["turns"][number];

interface ConversationRow {
  id: string;
  scope: TurnScopeJson;
  title: string;
  updated_at: Date;
}
type TurnScopeJson =
  | { kind: "case"; project_id: string; case_id: string }
  | { kind: "party"; record_id: string };

/** A citation as stored: its standing is read when shown, never stored. */
type StoredCitation = {
  start: number;
  end: number;
  sources: Omit<
    Turn["citations"][number]["sources"][number],
    "standing" | "newer_label" | "href" | "moment"
  >[];
};

interface TurnRow {
  id: string;
  role: "person" | "assistant";
  status: Turn["status"];
  text: string;
  citations: StoredCitation[];
  coverage: Turn["coverage"] | Record<string, never>;
  work_log: Turn["work_log"];
  drafts: Turn["drafts"];
  read_outside_text: boolean;
  adapter: string | null;
  model_name: string | null;
  model_version: string | null;
  usage: { share?: Turn["share"]; worked_ms?: number } | null;
  started_at: Date;
  created_at: Date;
}

const conversationOf = (r: ConversationRow) => ({
  id: r.id,
  scope: r.scope,
  title: r.title,
  updated_at: r.updated_at.toISOString(),
});

type Stood = Awaited<ReturnType<typeof citationStandings>>;

/**
 * Whether a running answer's work was cut off: one runs within its budget, under the key's
 * takeover, so a turn still `running` past it lost its process, and reads `failed`, saying so,
 * until runtime R1-8's sweep stores it so (quality F-1).
 */
const cutOff = (r: Pick<TurnRow, "status" | "started_at">, now: Date) =>
  r.status === "running" && now.getTime() - r.started_at.getTime() >= IN_FLIGHT_TAKEOVER_MS;

/** The turn as it stands now: one whose work was cut off reads `failed`, with its sentence. */
function standing(r: TurnRow, now: Date): TurnRow {
  if (!cutOff(r, now)) return r;
  const ending = endingOf({ how: "failed", error: null }, changedAnything(r.work_log));
  return { ...r, status: "failed", text: [r.text, ending].filter(Boolean).join("\n\n") };
}

const turnOf = (r: TurnRow, stood: Stood): Turn => ({
  id: r.id,
  role: r.role,
  status: r.status,
  text: r.text,
  citations: r.citations.map((c) => ({
    ...c,
    sources: c.sources.map((s) => ({
      ...s,
      ...(stood.get(targetKey(s)) ?? {
        standing: "unavailable" as const,
        newer_label: null,
        href: null,
        moment: null,
      }),
    })),
  })),
  coverage: r.coverage && "sentence" in r.coverage ? (r.coverage as Turn["coverage"]) : null,
  work_log: r.work_log,
  drafts: r.drafts,
  read_outside_text: r.read_outside_text,
  outside_text: outsideTextSentence(r.read_outside_text),
  share: r.usage?.share ?? null,
  model:
    r.adapter && r.model_name && r.model_version
      ? { adapter: r.adapter, name: r.model_name, version: r.model_version }
      : null,
  worked_ms: r.usage?.worked_ms ?? 0,
  created_at: r.created_at.toISOString(),
});

/**
 * Each Requirement an answer cites, named by its Case and its id in the definition while the turn
 * worked, named by its row as every reference names one; one the reader cannot read is left out.
 */
async function requirementRows(
  ctx: OperationContext,
  citations: TurnOutcome["citations"],
): Promise<StoredCitation[]> {
  const named = citations
    .flatMap((c) => c.sources)
    .filter((s) => s.target_kind === "case_requirement");
  const caseIds = [...new Set(named.map((s) => s.target_id.split("/")[0] ?? ""))];
  const rowOf = await requirementRowsOf(ctx.tx, caseIds);
  return citations.map((c) => ({
    ...c,
    sources: c.sources.flatMap((s) => {
      if (s.target_kind !== "case_requirement") return [s];
      const id = rowOf.get(s.target_id);
      return id ? [{ ...s, target_id: id }] : [];
    }),
  }));
}

/** The turns as the reader reads them now: each cited source with where it stands today. */
async function shownTurns(ctx: OperationContext, turns: TurnRow[]): Promise<Turn[]> {
  const cited = turns.flatMap((t) => t.citations.flatMap((c) => c.sources));
  const stood = await citationStandings(ctx.tx, cited);
  return turns.map((t) => turnOf(standing(t, ctx.now), stood));
}

/** Refuses when the assistant does not serve the caller's Organization (`assistant_enabled`). */
async function served(ctx: OperationContext) {
  refuseOffOwnPage(ctx.channel);
  refuseUnlessServed(await assistantSetting(ctx.tx, ctx, ctx.session.organizationId));
}

async function readConversation(tx: OperationContext["tx"], id: string) {
  const found = await one<ConversationRow>(
    tx,
    sql`SELECT id, scope, title, updated_at FROM conversations WHERE id = ${id}`,
  );
  if (!found) throw notFound("That conversation was not found.");
  return found;
}

const turnColumns = sql`id, role, status, text, citations, coverage, work_log, drafts,
  read_outside_text, adapter, model_name, model_version, usage, started_at, created_at`;

/**
 * A conversation's turns in order. A question and its answer are stored in one transaction, so
 * they share `created_at`; the person's words come first, since a followed answer's id was made by
 * the stream before the question's.
 */
const readTurns = (tx: OperationContext["tx"], conversationId: string) =>
  rows<TurnRow>(
    tx,
    sql`SELECT ${turnColumns} FROM conversation_turns WHERE conversation_id = ${conversationId}
         ORDER BY created_at, role = 'assistant', id`,
  );

const listConversations = implement(contracts.listConversations, {
  scope: "handler",
  async handler(ctx, input) {
    await served(ctx);
    const found = await pagedRowsBy<ConversationRow>(
      ctx.tx,
      input,
      {
        name: contracts.listConversations.name,
        direction: "desc",
        keys: [instantKey(sql`updated_at`), idKey(sql`id`)],
      },
      (p) =>
        sql`SELECT id, scope, title, updated_at${p.keys} FROM conversations
             WHERE (${input.case_id ?? null}::text IS NULL OR scope->>'case_id' = ${input.case_id ?? null})
               AND (${input.record_id ?? null}::text IS NULL OR scope->>'record_id' = ${input.record_id ?? null})
               AND ${p.after} ${p.tail}`,
    );
    return { items: found.items.map(conversationOf), next_cursor: found.next_cursor };
  },
});

const getConversation = implement(contracts.getConversation, {
  scope: "handler",
  async handler(ctx, input) {
    await served(ctx);
    const found = await readConversation(ctx.tx, input.conversation_id);
    return {
      ...conversationOf(found),
      turns: await shownTurns(ctx, await readTurns(ctx.tx, found.id)),
    };
  },
});

/** The scope a new conversation names, from the input; refused when it names none or both. */
function scopeOfInput(input: AskInput): TurnScopeJson {
  if (input.scope_kind === "case" && input.project_id && input.case_id)
    return { kind: "case", project_id: input.project_id, case_id: input.case_id };
  if (input.scope_kind === "party" && input.record_id)
    return { kind: "party", record_id: input.record_id };
  throw invalid("Name a case, with its project, or a party.");
}

const turnScope = (s: TurnScopeJson): TurnScope =>
  s.kind === "case"
    ? { kind: "case", projectId: s.project_id, caseId: s.case_id }
    : { kind: "party", recordId: s.record_id };

/** The most characters of earlier turns a turn sends the model again. */
const HISTORY_CHARACTERS = 20_000;

/**
 * The newest earlier turns that fit `HISTORY_CHARACTERS`, in whole pairs of the person's turn and
 * the answer, so what is sent starts with the person's; and how many of the first were left out,
 * which the coverage note says (quality F-9). The lean form of Claude's compaction: the API leaves
 * which history to send to the application.
 */
function recentHistory(turns: { role: TurnRow["role"]; text: string }[]) {
  let start = turns.length;
  let used = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.role !== "person") continue;
    const size = turns.slice(i, start).reduce((n, t) => n + t.text.length, 0);
    if (used + size > HISTORY_CHARACTERS) break;
    used += size;
    start = i;
  }
  return { history: turns.slice(start), leftOut: start };
}

/**
 * The conversation to continue, with its newest turns as text, or a new one's scope. A conversation
 * an earlier answer of which read outside text stays tainted (ADR 0013, section 8), whether or not
 * that answer is sent again: its words may have steered the turns that are, so this turn starts as
 * having read outside text.
 */
async function priorOf(deps: ServiceDeps, caller: CallerContext, input: AskInput) {
  if (!input.conversation_id)
    return { scope: scopeOfInput(input), history: [], leftOut: 0, readOutsideText: false };
  return withSession(deps.db, caller.session, async (tx) => {
    const found = await readConversation(tx, input.conversation_id as string);
    const all = await readTurns(tx, found.id);
    // An answer still running, and the question just before it, have no answer to send yet.
    const turns = all.filter(
      (t, i) =>
        t.status !== "running" && !(t.role === "person" && all[i + 1]?.status === "running"),
    );
    return {
      scope: found.scope,
      ...recentHistory(turns.map((t) => ({ role: t.role, text: t.text }))),
      readOutsideText: turns.some((t) => t.read_outside_text),
    };
  });
}

/** The turn stored for the request: its conversation, and its answer's id. */
interface Prepared {
  conversationId: string;
  answerId: string;
}

/** The task the input asks for, refused when its scope or fields are not given. */
function taskOf(scope: TurnScopeJson, input: AskInput) {
  if (!input.task) return undefined;
  if (scope.kind !== "case") throw invalid("This works on a case.");
  const at = { projectId: scope.project_id, caseId: scope.case_id };
  if (input.task === "draft_reason") {
    if (!(input.requirement_id && input.outcome))
      throw invalid("Choose an outcome on a step of this case first.");
    return draftReason(at, input.requirement_id, input.outcome);
  }
  if (!(input.page_id && input.block_id && input.action))
    throw invalid("Choose a part of a page and what to do with it.");
  return pageSelection(at, input.page_id, input.block_id, input.action);
}

/** The answer stored under the request's key, with what it was asked with, or none. */
async function keyedAnswer(deps: ServiceDeps, caller: CallerContext, key: string) {
  return withSession(deps.db, caller.session, (tx) =>
    one<{
      id: string;
      conversation_id: string;
      status: Turn["status"];
      request_hash: string;
      started_at: Date;
    }>(
      tx,
      sql`SELECT id, conversation_id, status, request_hash, started_at FROM conversation_turns
           WHERE created_by_actor_id = ${caller.actor.id} AND request_key = ${key}`,
    ),
  );
}

/**
 * A retry's answer from the turn its key stored: refused for another request under the key,
 * `in_flight` while the turn runs, else the stored turn, whatever ended it. Never runs it again.
 */
async function retried(
  deps: ServiceDeps,
  caller: CallerContext,
  key: RunKey,
): Promise<Prepared | null> {
  const found = await keyedAnswer(deps, caller, key.key);
  if (!found) return null;
  if (found.request_hash !== key.hash)
    throw new ServiceError(
      "idempotency_mismatch",
      "This idempotency key was already used with a different request.",
    );
  if (found.status === "running" && !cutOff(found, deps.clock.now())) throw inFlight();
  return { conversationId: found.conversation_id, answerId: found.id };
}

/** The request's idempotency key and its hash, which the stored answer keeps. */
interface RunKey {
  key: string;
  hash: string;
}

/** Thrown inside Open when another request stored the key first, so Open stores nothing. */
class KeyTaken extends Error {}

/**
 * Opens the turn as the person, in one transaction: the conversation, new or moved to now, the
 * person's words, and the answer `running`, keyed by the request. Null when another request with
 * the key stored first (the unique index decides a race).
 */
async function openTurn(
  deps: ServiceDeps,
  caller: CallerContext,
  input: AskInput,
  scope: TurnScopeJson,
  answer: { id: string; key: RunKey | null; startedAt: Date },
): Promise<Prepared | null> {
  try {
    return await runAs(deps, caller, contracts.askAssistant.name, async (ctx) => {
      const conversation = await upsertConversation(ctx, input, scope);
      await insertTurn(ctx, conversation.id, {
        id: uuidv7(),
        role: "person",
        status: "completed",
        text: input.text,
        started_at: answer.startedAt,
      });
      const stored = await insertTurn(ctx, conversation.id, {
        id: answer.id,
        role: "assistant",
        status: "running",
        text: "",
        started_at: answer.startedAt,
        key: answer.key,
      });
      if (!stored) throw new KeyTaken();
      return { conversationId: conversation.id, answerId: stored.id };
    });
  } catch (error) {
    if (error instanceof KeyTaken) return null;
    throw error;
  }
}

/** The refusal of a write to an answer that already ended: nothing more is done in it. */
const answerEnded = () => new ServiceError("conflict", "This answer has already ended. Ask again.");

/** Names a write on the running answer in the write's own commit; an ended answer takes none. */
const keepOn =
  (answerId: string): KeepWrite =>
  async (ctx, entry, draft) => {
    const named = await ctx.tx.execute(
      sql`UPDATE conversation_turns
             SET work_log = work_log || ${jsonb([entry])}, drafts = drafts || ${jsonb(draft ? [draft] : [])}
           WHERE id = ${answerId} AND status = 'running'`,
    );
    if (named.rowCount !== 1) throw answerEnded();
  };

/** Works the turn as the person on the assistant's channel, before any transaction opens. */
async function prepareTurn(
  deps: RegistryDeps,
  caller: CallerContext,
  input: AskInput,
): Promise<Prepared> {
  refuseOffOwnPage(caller.channel);
  refuseUnlessServed(
    await withSession(deps.db, caller.session, (tx) =>
      assistantSetting(tx, deps, caller.session.organizationId),
    ),
  );
  // Refused before anything is stored: a deployment with no text completion has no assistant.
  if (!deps.ports.text)
    throw new ServiceError("unavailable", "The assistant is unavailable in this deployment.");
  const key = caller.idempotencyKey
    ? { key: caller.idempotencyKey, hash: requestHash(contracts.askAssistant.name, input) }
    : null;
  const again = key ? await retried(deps, caller, key) : null;
  if (again) return again;
  // One of the person's three places, held while the turn is worked (quality api A-7).
  const release = reserveTurn(caller.actor.id);
  try {
    return await workTurn(deps, caller, input, key);
  } finally {
    release();
  }
}

async function workTurn(
  deps: RegistryDeps,
  caller: CallerContext,
  input: AskInput,
  key: RunKey | null,
): Promise<Prepared> {
  const { scope, history, leftOut, readOutsideText } = await priorOf(deps, caller, input);
  const task = taskOf(scope, input);
  const opened = await openTurn(deps, caller, input, scope, {
    id: caller.stream?.turnId ?? uuidv7(),
    key,
    startedAt: deps.clock.now(),
  });
  // Another request with the key stored its turn first: this one answers that turn.
  if (!opened) return (await retried(deps, caller, key as RunKey)) as Prepared;
  const { idempotencyKey: _key, ...person } = caller;
  const outcome = await runTurn({
    deps,
    execute: deps.registryCall,
    caller: {
      ...person,
      channel: "assistant",
      turn: { personText: input.text, readOutsideText },
    },
    scope: turnScope(scope),
    history,
    leftOut,
    text: input.text,
    task,
    keep: keepOn(opened.answerId),
  });
  await endTurn(deps, caller, opened.answerId, outcome);
  return opened;
}

/** Stores how the turn ended: its text, citations, coverage, work, Drafts, model and usage. */
async function endedAs(ctx: OperationContext, answerId: string, outcome: TurnOutcome) {
  const usage = {
    ...outcome.usage,
    share: outcome.share,
    worked_ms: outcome.workedMs,
    refused_citations: outcome.refusedCitations,
  };
  const coverage = {
    sentence: outcome.coverage.sentence,
    read: outcome.coverage.read,
    case_versions: outcome.coverage.case_versions.map((c) => ({
      case_id: c.caseId,
      number: c.number,
      version: c.version,
    })),
  };
  const ended = await ctx.tx.execute(
    sql`UPDATE conversation_turns
           SET status = ${outcome.ended?.how ?? "completed"}, text = ${outcome.text},
               citations = ${jsonb(await requirementRows(ctx, outcome.citations))},
               coverage = ${jsonb(coverage)}, work_log = ${jsonb(outcome.work)},
               drafts = ${jsonb(outcome.drafts)}, read_outside_text = ${outcome.readOutsideText},
               adapter = ${outcome.model.adapter}, model_name = ${outcome.model.name},
               model_version = ${outcome.model.version}, usage = ${jsonb(usage)}
         WHERE id = ${answerId} AND status = 'running'`,
  );
  if (ended.rowCount !== 1) throw answerEnded();
}

/**
 * Ends the running answer with what the turn did, a busy database waited on, since the model's
 * work is paid for. A store that still fails ends it `failed` with its work, so a retry is never
 * kept waiting on a turn already over.
 */
async function endTurn(
  deps: ServiceDeps,
  caller: CallerContext,
  answerId: string,
  outcome: TurnOutcome,
): Promise<void> {
  const store = (o: TurnOutcome) =>
    whileBusy(() =>
      runAs(deps, caller, contracts.askAssistant.name, (ctx) => endedAs(ctx, answerId, o)),
    );
  try {
    await store(outcome);
  } catch (error) {
    const ended = { how: "failed" as const, error };
    await store({
      ...outcome,
      text: endingOf(ended, changedAnything(outcome.work)),
      citations: [],
      ended,
    }).catch(() => undefined);
    throw error;
  }
}

/** One turn's row, the person's or the running answer; none when the key was stored first. */
function insertTurn(
  ctx: OperationContext,
  conversationId: string,
  turn: Pick<TurnRow, "id" | "role" | "status" | "text" | "started_at"> & { key?: RunKey | null },
) {
  return one<{ id: string }>(
    ctx.tx,
    sql`INSERT INTO conversation_turns (id, organization_id, conversation_id, role, status, text,
          request_key, request_hash, started_at, created_by_actor_id)
        VALUES (${turn.id}, ${ctx.session.organizationId}, ${conversationId}, ${turn.role},
          ${turn.status}, ${turn.text}, ${turn.key?.key ?? null}, ${turn.key?.hash ?? null},
          ${turn.started_at}, ${ctx.actor.id})
        ON CONFLICT (organization_id, created_by_actor_id, request_key)
          WHERE request_key IS NOT NULL DO NOTHING
        RETURNING id`,
  );
}

/** The conversation, new or continued, moved to now. */
async function upsertConversation(ctx: OperationContext, input: AskInput, scope: TurnScopeJson) {
  if (input.conversation_id) {
    const found = await one<ConversationRow>(
      ctx.tx,
      sql`UPDATE conversations SET updated_at = now() WHERE id = ${input.conversation_id}
          RETURNING id, scope, title, updated_at`,
    );
    if (!found) throw notFound("That conversation was not found.");
    return found;
  }
  const title = input.text.replace(/\s+/g, " ").slice(0, 120);
  return (await one<ConversationRow>(
    ctx.tx,
    sql`INSERT INTO conversations (id, organization_id, owner_actor_id, scope, title, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${ctx.actor.id}, ${jsonb(scope)}, ${title}, ${ctx.actor.id})
        RETURNING id, scope, title, updated_at`,
  )) as ConversationRow;
}

const askAssistant = implement(contracts.askAssistant, {
  scope: "own",
  prepare: prepareTurn,
  // The turn is stored as it runs and answers its own retries (quality F-1).
  keyedByRun: true,
  // Reading the stored turn back waits a moment on a busy database, not the person.
  retryWhenBusy: true,
  async handler(ctx, _input, prepared) {
    const { conversationId, answerId } = prepared as Prepared;
    const conversation = await readConversation(ctx.tx, conversationId);
    // The answer, and the question stored with it in one transaction.
    const pair = await rows<TurnRow>(
      ctx.tx,
      sql`SELECT ${turnColumns} FROM conversation_turns t
           WHERE t.conversation_id = ${conversationId}
             AND t.created_at = (SELECT created_at FROM conversation_turns WHERE id = ${answerId})
             AND (t.id = ${answerId} OR t.role = 'person')
           ORDER BY t.role = 'assistant', t.id`,
    );
    return { conversation: conversationOf(conversation), turns: await shownTurns(ctx, pair) };
  },
});

export const assistantOperations = [listConversations, getConversation, askAssistant];
