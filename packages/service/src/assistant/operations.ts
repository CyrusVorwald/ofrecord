import { uuidv7 } from "@ofrecord/db/ids";
import { outsideTextSentence } from "@ofrecord/engine";
import * as contracts from "@ofrecord/schemas/contracts/assistant";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { invalid, notFound, notPermitted } from "../errors.ts";
import { standingsOf, targetKey } from "../pages/targets.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import {
  type CallerContext,
  implement,
  type OperationContext,
  type ServiceDeps,
} from "../registry/definition.ts";
import { one, rows, withSession } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { assistantSetting, refuseUnlessServed } from "./enabled.ts";
import { type Execute, requirementRowsOf } from "./reads.ts";
import { draftReason, pageSelection } from "./tasks.ts";
import { changedAnything, failure, runTurn, type TurnOutcome, type TurnScope } from "./turn.ts";

/**
 * The assistant's operations (ADR 0013, section 2; docs/api-surface.md, wave 6), only from the
 * person's own session in OfRecord. A conversation and its turns are their owner's alone, which
 * row-level security holds. `ask-assistant` works the turn before its transaction opens, each read
 * and write its own registry call as the person, committed as it is made; its transaction stores
 * the two turns. A turn stopped on purpose is stored with what it did, and so is one that failed
 * after it acted or drafted, so the answer is a 200 a retry with the request's key replays rather
 * than acting again; one that failed having changed nothing is refused, its key released, and a
 * retry runs it afresh (quality F-1).
 */

type AskInput = z.output<typeof contracts.askAssistant.input>;
type Turn = z.output<typeof contracts.getConversation.output>["turns"][number];

/** What the assistant's turn needs of the service: the registry itself, to call as the person. */
type AssistantDeps = ServiceDeps & { registryCall?: Execute };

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

type Stood = Awaited<ReturnType<typeof standingsOf>>;

const turnOf = (r: TurnRow, stood: Stood): Turn => ({
  id: r.id,
  role: r.role,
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
  const stood = await standingsOf(ctx.tx, cited);
  return turns.map((t) => turnOf(t, stood));
}

const ONLY_HERE = "Only you can ask the assistant, in OfRecord.";
const ownSession = (channel: string) => {
  if (channel !== "web") throw notPermitted(ONLY_HERE);
};

/** Refuses when the assistant does not serve the caller's Organization (`assistant_enabled`). */
async function served(ctx: OperationContext) {
  ownSession(ctx.channel);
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

const readTurns = (tx: OperationContext["tx"], conversationId: string) =>
  rows<TurnRow>(
    tx,
    sql`SELECT id, role, text, citations, coverage, work_log, drafts, read_outside_text, adapter,
               model_name, model_version, usage, started_at, created_at
          FROM conversation_turns WHERE conversation_id = ${conversationId}
         ORDER BY created_at, id`,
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
    const turns = await readTurns(tx, found.id);
    return {
      scope: found.scope,
      ...recentHistory(turns.map((t) => ({ role: t.role, text: t.text }))),
      readOutsideText: turns.some((t) => t.read_outside_text),
    };
  });
}

interface Prepared {
  scope: TurnScopeJson;
  outcome: TurnOutcome;
}

/** The task the input asks for, refused when its scope or fields are not given. */
function taskOf(scope: TurnScopeJson, input: AskInput) {
  if (!input.task) return undefined;
  if (scope.kind !== "case") throw invalid("This works on a case.");
  const at = { projectId: scope.project_id, caseId: scope.case_id };
  if (input.task === "draft_reason") {
    if (!(input.requirement_id && input.outcome))
      throw invalid("Choose an outcome on a requirement of this case first.");
    return draftReason(at, input.requirement_id, input.outcome);
  }
  if (!(input.page_id && input.block_id && input.action))
    throw invalid("Choose a part of a page and what to do with it.");
  return pageSelection(at, input.page_id, input.block_id, input.action);
}

/** Works the turn as the person on the assistant's channel, before any transaction opens. */
async function prepareTurn(deps: AssistantDeps, caller: CallerContext, input: AskInput) {
  ownSession(caller.channel);
  refuseUnlessServed(
    await withSession(deps.db, caller.session, (tx) =>
      assistantSetting(tx, deps, caller.session.organizationId),
    ),
  );
  if (!deps.registryCall) throw new Error("The assistant needs the registry to call.");
  const { scope, history, leftOut, readOutsideText } = await priorOf(deps, caller, input);
  const task = taskOf(scope, input);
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
  });
  if (outcome.ended?.how === "failed" && !changedAnything(outcome.work))
    failure(outcome.ended.error);
  return { scope, outcome } satisfies Prepared;
}

/** One turn's row, the person's or the assistant's. */
async function insertTurn(
  ctx: OperationContext,
  conversationId: string,
  turn: Partial<TurnRow> & Pick<TurnRow, "role" | "text" | "started_at">,
) {
  const o = ctx.session.organizationId;
  const row = await one<TurnRow>(
    ctx.tx,
    sql`INSERT INTO conversation_turns (id, organization_id, conversation_id, role, text, citations,
          coverage, work_log, drafts, read_outside_text, context_mode, adapter, model_name,
          model_version, usage, started_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${o}, ${conversationId}, ${turn.role}, ${turn.text},
          ${jsonb(turn.citations ?? [])}, ${jsonb(turn.coverage ?? {})}, ${jsonb(turn.work_log ?? [])},
          ${jsonb(turn.drafts ?? [])}, ${turn.read_outside_text ?? false},
          ${turn.role === "assistant" ? "full" : null}, ${turn.adapter ?? null},
          ${turn.model_name ?? null}, ${turn.model_version ?? null},
          ${turn.usage ? jsonb(turn.usage) : null}, ${turn.started_at}, ${ctx.actor.id})
        RETURNING id, role, text, citations, coverage, work_log, drafts, read_outside_text, adapter,
          model_name, model_version, usage, started_at, created_at`,
  );
  return row as TurnRow;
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
  scope: "handler",
  prepare: (deps, caller, input) => prepareTurn(deps as AssistantDeps, caller, input),
  // The answer is worked and paid for; a busy database waits a moment, not the person.
  retryWhenBusy: true,
  async handler(ctx, input, prepared) {
    const { scope, outcome } = prepared as Prepared;
    const conversation = await upsertConversation(ctx, input, scope);
    const asked = await insertTurn(ctx, conversation.id, {
      role: "person",
      text: input.text,
      started_at: outcome.startedAt,
    });
    const answered = await insertTurn(ctx, conversation.id, {
      role: "assistant",
      text: outcome.text,
      citations: await requirementRows(ctx, outcome.citations),
      coverage: {
        sentence: outcome.coverage.sentence,
        read: outcome.coverage.read,
        case_versions: outcome.coverage.case_versions.map((c) => ({
          case_id: c.caseId,
          number: c.number,
          version: c.version,
        })),
      },
      work_log: outcome.work,
      drafts: outcome.drafts,
      read_outside_text: outcome.readOutsideText,
      adapter: outcome.model.adapter,
      model_name: outcome.model.name,
      model_version: outcome.model.version,
      usage: {
        ...outcome.usage,
        share: outcome.share,
        worked_ms: outcome.workedMs,
        refused_citations: outcome.refusedCitations,
      } as TurnRow["usage"],
      started_at: outcome.startedAt,
    });
    return {
      conversation: conversationOf(conversation),
      turns: await shownTurns(ctx, [asked, answered]),
    };
  },
});

export const assistantOperations = [listConversations, getConversation, askAssistant];
