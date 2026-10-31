import { uuidv7 } from "@ofrecord/db/ids";
import { canonical } from "@ofrecord/engine";
import type {
  Drafted,
  DraftReason,
  DraftStatus,
  OutputOf,
  PermissionDecision,
} from "@ofrecord/schemas";
import { contracts } from "@ofrecord/schemas";
import type { listDrafts } from "@ofrecord/schemas/contracts/drafts";
import { reviewedInput, sameReviewedInput } from "@ofrecord/schemas/draft-input";
import type { Span } from "@ofrecord/schemas/provenance";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { notFound, ServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { asActor } from "../permissions.ts";
import type { CallerContext, OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, textArray, uuidArray } from "../sql.ts";
import { subjectsOf } from "./subject.ts";
import { draftWords } from "./words.ts";

/**
 * The stored Draft (ADR 0013, sections 4 to 6): made by the gateway, read and edited by its owner,
 * sent or discarded by them, and opened for audit by an administrator. Staleness is derived on
 * every read from the Case's version against the Draft's base, never stored.
 */

export interface DraftRow {
  id: string;
  project_id: string | null;
  case_id: string | null;
  owner_actor_id: string;
  operation: string;
  input: Record<string, unknown>;
  input_hash: string;
  amended_input: Record<string, unknown> | null;
  provenance: Provenance[];
  base_version: number | null;
  drafted_via: string;
  why: DraftReason[];
  decision: PermissionDecision;
  confirmation: string;
  changes: string[];
  status: "open" | "sent" | "discarded" | "superseded";
  discard_reason: string | null;
  resolved_at: Date | null;
  result: unknown;
  created_at: Date;
}

/** Who wrote which characters of one text field, over the text as it stands. */
export interface Provenance {
  field: string;
  spans: Span[];
}

/** What a sent Draft's entry and audit row name (ADR 0013, section 6). */
export interface SentDraft {
  id: string;
  drafted_via: string;
  edited: boolean;
  input_hash: string;
}

export const draftColumns = sql`id, project_id, case_id, owner_actor_id, operation, input, input_hash, amended_input, provenance, base_version, drafted_via, why, decision, confirmation, changes, status, discard_reason, resolved_at, result, created_at`;

/**
 * The hash the record keeps of a Draft's original input, in place of its text, which `draft.sent`
 * audit rows and the decision's record carry: of the input less `expected_version`, as the person
 * reviews it (`reviewedInput`), so the same proposal after the case moved hashes the same.
 */
export const inputHashOf = (operation: string, input: Record<string, unknown>) =>
  sha256Hex(canonical({ operation, input: reviewedInput(input) }));

/** How long a client's same call answers the same Draft rather than making another. */
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The Draft a client's same call made within a day, whatever became of it, so a retry learns it
 * was sent, discarded and why, or is still open (DECISIONS.md, the drafted MCP answer).
 */
export function findRetry(
  tx: Tx,
  key: { owner: string; channel: string; operation: string; hash: string; now: Date },
): Promise<DraftRow | undefined> {
  const since = new Date(key.now.getTime() - RETRY_WINDOW_MS);
  return one<DraftRow>(
    tx,
    sql`SELECT ${draftColumns} FROM drafts
         WHERE owner_actor_id = ${key.owner} AND drafted_via = ${key.channel}
           AND operation = ${key.operation} AND input_hash = ${key.hash} AND created_at > ${since}
         ORDER BY created_at DESC, id DESC LIMIT 1`,
  );
}

export async function readDraft(tx: Tx, id: string, lock = false): Promise<DraftRow> {
  const found = await one<DraftRow>(
    tx,
    lock
      ? sql`SELECT ${draftColumns} FROM drafts WHERE id = ${id} FOR UPDATE`
      : sql`SELECT ${draftColumns} FROM drafts WHERE id = ${id}`,
  );
  if (!found) throw notFound("That draft was not found.");
  return found;
}

/** What sending would run: the person's edits over the drafter's input. */
export const effectiveInput = (row: Pick<DraftRow, "input" | "amended_input">) =>
  row.amended_input ?? row.input;

export const isEdited = (row: Pick<DraftRow, "input" | "amended_input">) =>
  row.amended_input !== null && !sameReviewedInput(row.amended_input, row.input);

/**
 * Where a Draft's Case stands now: its version, and whether the act can no longer be taken, since
 * the Case ended under a command, or the Requirement a `decide` or `reconfirm` names no longer
 * waits for it (wave 5 static review A9, exploratory X-S7). Null fields for a Draft about no Case
 * or one the reader cannot see.
 */
export interface DraftCaseStanding {
  version: number | null;
  settled: "ended" | "decided" | null;
}

const NO_CASE: DraftCaseStanding = { version: null, settled: null };

/** The commands a Case's end leaves with nothing to act on. */
const commandNames = new Set<string>(
  contracts.filter((c) => c.kind === "command").map((c) => c.name),
);

/** Each Draft's standing on its Case, read in one statement, by Draft id. */
export async function draftCaseStandings(
  tx: Tx,
  drafts: readonly Pick<DraftRow, "id" | "case_id" | "operation" | "input">[],
): Promise<Map<string, DraftCaseStanding>> {
  const asked = drafts.filter((d) => d.case_id !== null);
  const out = new Map<string, DraftCaseStanding>(drafts.map((d) => [d.id, NO_CASE]));
  if (asked.length === 0) return out;
  const found = await rows<{ id: string; version: number; ended: boolean; waits: boolean | null }>(
    tx,
    sql`SELECT d.id, c.version::int AS version, c.final_state IS NOT NULL AS ended,
               (SELECT CASE WHEN d.operation = 'reconfirm' THEN cr.awaiting_reconfirmation ELSE cr.status = 'open' END
                  FROM case_requirements cr
                 WHERE cr.case_id = c.id AND cr.requirement_id = COALESCE(d.requirement_id,
                       (SELECT r.requirement_id FROM decisions x JOIN case_requirements r ON r.id = x.case_requirement_id
                         WHERE x.id::text = d.decision_id))) AS waits
          FROM jsonb_to_recordset(${jsonb(
            asked.map((d) => ({
              id: d.id,
              case_id: d.case_id,
              operation: d.operation,
              requirement_id:
                typeof d.input.requirement_id === "string" ? d.input.requirement_id : null,
              decision_id: typeof d.input.decision_id === "string" ? d.input.decision_id : null,
            })),
          )}) AS d(id uuid, case_id uuid, operation text, requirement_id text, decision_id text)
          JOIN cases c ON c.id = d.case_id`,
  );
  const byId = new Map(drafts.map((d) => [d.id, d]));
  for (const f of found) {
    const draft = byId.get(f.id);
    const decides = draft?.operation === "decide" || draft?.operation === "reconfirm";
    const settled =
      f.ended && commandNames.has(draft?.operation ?? "")
        ? "ended"
        : decides && f.waits === false
          ? "decided"
          : null;
    out.set(f.id, { version: f.version, settled });
  }
  return out;
}

/** One Draft's standing on its Case. */
export const draftCaseStanding = async (
  tx: Tx,
  draft: Pick<DraftRow, "id" | "case_id" | "operation" | "input">,
): Promise<DraftCaseStanding> => (await draftCaseStandings(tx, [draft])).get(draft.id) ?? NO_CASE;

/**
 * A Draft's status as every read gives it: superseded once its act can no longer be taken, stale
 * once its Case has passed its base, else as stored.
 */
export const statusOf = (
  row: Pick<DraftRow, "status" | "base_version">,
  standing: DraftCaseStanding,
): DraftStatus => {
  if (row.status !== "open") return row.status;
  if (standing.settled) return "superseded";
  return row.base_version !== null &&
    standing.version !== null &&
    standing.version > row.base_version
    ? "stale"
    : "open";
};

const draftUrlOf = (publicUrl: string, id: string) => `${new URL(publicUrl).origin}/drafts/${id}`;

/**
 * Who drafted each channel, as a label reads it: the client's name as the Organization's list has
 * it, every client read in one statement.
 */
async function draftersOf(tx: Tx, channels: readonly string[]): Promise<Map<string, string>> {
  const clients = [...new Set(channels.filter((c) => c !== "assistant"))];
  const slugOf = (channel: string) => channel.replace(/^(mcp|api):/, "");
  const found =
    clients.length === 0
      ? []
      : await rows<{ slug: string; name: string }>(
          tx,
          sql`SELECT DISTINCT ON (slug) slug, name FROM oauth_clients
               WHERE slug = ANY(${textArray(clients.map(slugOf))}) ORDER BY slug, created_at DESC`,
        );
  const names = new Map(found.map((f) => [f.slug, f.name]));
  return new Map(
    channels.map((c) => [c, c === "assistant" ? "the assistant" : (names.get(slugOf(c)) ?? c)]),
  );
}

/** The answer a held write gives, and a retry of it (ADR 0017, section 8). */
export function asDrafted(
  row: DraftRow,
  publicUrl: string,
  standing: DraftCaseStanding,
): Drafted["draft"] {
  return {
    id: row.id,
    operation: row.operation,
    confirmation: row.confirmation,
    changes: row.changes,
    why: row.why,
    url: draftUrlOf(publicUrl, row.id),
    status: statusOf(row, standing),
    reason: row.discard_reason,
    ...(row.status === "sent" ? { result: row.result } : {}),
  };
}

type Summary = OutputOf<typeof listDrafts>["items"][number];

/**
 * Drafts as a list reads them, in their order: their standings (unless given), subjects and
 * drafters each read once for all of them, so a page costs the same statements however long.
 */
export async function summariesOf(
  ctx: Pick<OperationContext, "tx" | "publicUrl">,
  drafts: readonly DraftRow[],
  given?: Map<string, DraftCaseStanding>,
): Promise<Summary[]> {
  const standings = given ?? (await draftCaseStandings(ctx.tx, drafts));
  const subjects = await subjectsOf(ctx.tx, drafts);
  const by = await draftersOf(
    ctx.tx,
    drafts.map((d) => d.drafted_via),
  );
  return drafts.map((row) =>
    summaryFrom(
      ctx,
      row,
      standings.get(row.id) ?? NO_CASE,
      subjects.get(row.id) ?? null,
      by.get(row.drafted_via) ?? row.drafted_via,
    ),
  );
}

/** One Draft as a list reads it, through `summariesOf`. */
export async function summaryOf(
  ctx: Pick<OperationContext, "tx" | "publicUrl">,
  row: DraftRow,
  standing?: DraftCaseStanding,
): Promise<Summary> {
  const [summary] = await summariesOf(ctx, [row], standing && new Map([[row.id, standing]]));
  return summary as Summary;
}

/** One Draft as a list reads it, from what `summariesOf` read. */
function summaryFrom(
  ctx: Pick<OperationContext, "publicUrl">,
  row: DraftRow,
  standing: DraftCaseStanding,
  subject: Summary["subject"],
  by: string,
): Summary {
  const { title, act } = draftWords({
    operation: row.operation,
    input: effectiveInput(row),
    subject,
  });
  return {
    id: row.id,
    operation: row.operation,
    status: statusOf(row, standing),
    confirmation: row.confirmation,
    why: row.why,
    drafted_via: row.drafted_via,
    drafted_by: by,
    edited: isEdited(row),
    project_id: row.project_id,
    case_id: row.case_id,
    subject,
    title,
    act,
    url: draftUrlOf(ctx.publicUrl, row.id),
    created_at: row.created_at.toISOString(),
  };
}

type NewDraft = {
  operation: string;
  input: Record<string, unknown>;
  why: DraftReason[];
  decision: PermissionDecision;
  confirmation: string;
  changes: string[];
  provenance: Provenance[];
};

/**
 * A new Draft and its first event, written as the person it is for: the caller, or `madeFor`, a
 * person a suggestion is made for (a page's writer, ADR 0016, section 4), whose binding the rows are
 * written under since a Draft is its owner's alone, the caller named as its creator.
 */
export async function insertDraft(
  ctx: OperationContext,
  draft: NewDraft,
  madeFor?: OperationContext["actor"],
): Promise<DraftRow> {
  if (!madeFor || madeFor.id === ctx.actor.id) return writeDraft(ctx, ctx.actor.id, draft);
  return asActor(ctx.tx, madeFor.id, (tx) =>
    writeDraft({ ...ctx, tx, actor: madeFor }, ctx.actor.id, draft),
  );
}

async function writeDraft(
  ctx: OperationContext,
  createdBy: string,
  draft: NewDraft,
): Promise<DraftRow> {
  const caseId = typeof draft.input.case_id === "string" ? draft.input.case_id : null;
  const where = caseId
    ? await one<{ project_id: string; version: number }>(
        ctx.tx,
        sql`SELECT project_id, version::int AS version FROM cases WHERE id = ${caseId}`,
      )
    : null;
  const projectId =
    where?.project_id ??
    (typeof draft.input.project_id === "string" ? draft.input.project_id : null);
  const id = uuidv7();
  const scope = scopeOf(ctx);
  const hash = inputHashOf(draft.operation, draft.input);
  // Two identical calls at once make one Draft: the second is answered with the first (N10).
  const inserted = await rows<{ id: string }>(
    ctx.tx,
    sql`INSERT INTO drafts (id, organization_id, project_id, case_id, owner_actor_id, operation, input, input_hash, provenance, base_version,
          drafted_via, why, decision, confirmation, changes, status, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${projectId}, ${where ? caseId : null}, ${ctx.actor.id}, ${draft.operation},
          ${jsonb(draft.input)}, ${hash}, ${jsonb(draft.provenance)}, ${where?.version ?? null},
          ${ctx.channel}, ${textArray(draft.why)}, ${jsonb(draft.decision)}, ${draft.confirmation}, ${textArray(draft.changes)},
          'open', ${createdBy})
        ON CONFLICT (organization_id, owner_actor_id, drafted_via, operation, input_hash) WHERE status = 'open' DO NOTHING
        RETURNING id`,
  );
  if (inserted.length === 0) {
    const open = await one<DraftRow>(
      ctx.tx,
      sql`SELECT ${draftColumns} FROM drafts WHERE owner_actor_id = ${ctx.actor.id} AND drafted_via = ${ctx.channel}
           AND operation = ${draft.operation} AND input_hash = ${hash} AND status = 'open'`,
    );
    if (open) return open;
  }
  await recordEvent(ctx, { id, project_id: projectId, case_id: where ? caseId : null }, "made", {
    ...(createdBy === ctx.actor.id ? {} : { detail: { made_by: createdBy } }),
  });
  await audit(
    ctx.tx,
    { ...scope, actorId: createdBy },
    {
      kind: "draft.made",
      actorId: createdBy,
      channel: ctx.channel,
      subjectKind: "draft",
      subjectId: id,
      detail: { operation: draft.operation, why: draft.why, rule: draft.decision.rule },
    },
  );
  return readDraft(ctx.tx, id);
}

/**
 * Records what happened to a Draft, and tells its owner's open pages: a `draft.changed` event, which
 * row-level security shows to whoever reads the Draft, its owner alone (wave 5, parity P-A1).
 */
export async function recordEvent(
  ctx: Pick<OperationContext, "tx" | "actor" | "channel" | "session" | "now" | "emit">,
  draft: Pick<DraftRow, "id" | "project_id" | "case_id">,
  kind: "made" | "edited" | "reviewed_again" | "sent" | "discarded" | "restored" | "superseded",
  extra: { reason?: string | null; detail?: Record<string, unknown> } = {},
): Promise<void> {
  await ctx.tx.execute(
    sql`INSERT INTO draft_events (id, organization_id, draft_id, kind, actor_id, channel, reason, detail, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${draft.id}, ${kind}, ${ctx.actor.id}, ${ctx.channel},
          ${extra.reason ?? null}, ${jsonb(extra.detail ?? {})}, ${ctx.actor.id})`,
  );
  ctx.emit([
    {
      type: "draft.changed",
      subjectId: draft.id,
      projectId: draft.project_id,
      ...(draft.case_id ? { caseId: draft.case_id } : {}),
      payload: { draft_id: draft.id, change: kind },
    },
  ]);
}

/**
 * What became of a resolved Draft about a Case, without its text (wave 6; ADR 0013, section 4),
 * written by its owner in the transaction that sends or discards it, both instants by the
 * database's clock, so process health reads its fate and timing as the Case is read.
 */
export async function recordOutcome(tx: Tx, draftId: string, actorId: string): Promise<void> {
  await tx.execute(
    sql`INSERT INTO draft_outcomes (id, organization_id, project_id, case_id, draft_id, outcome, drafted_via, drafted_at, resolved_at, created_by_actor_id)
        SELECT ${uuidv7()}, organization_id, project_id, case_id, id,
               CASE WHEN status = 'discarded' THEN 'discarded' WHEN amended_input IS NULL THEN 'sent_as_is' ELSE 'sent_edited' END,
               drafted_via, created_at,
               -- A discard is counted once its Undo window passed (eow-c C8), at the instant its
               -- event recorded, by the same clock; a send, now.
               CASE WHEN status = 'discarded'
                    THEN COALESCE((SELECT max(e.created_at) FROM draft_events e WHERE e.draft_id = drafts.id AND e.kind = 'discarded'), transaction_timestamp())
                    ELSE transaction_timestamp() END,
               ${actorId}
          FROM drafts WHERE id = ${draftId} AND case_id IS NOT NULL AND status IN ('sent', 'discarded')
           AND NOT EXISTS (SELECT 1 FROM draft_outcomes o WHERE o.draft_id = drafts.id)`,
  );
}

/**
 * Marks the Draft sent in the transaction of the act it ran, so the act and the Draft's fate commit
 * together or not at all; a Draft sent meanwhile refuses the second send.
 */
export async function markSent(
  ctx: OperationContext,
  sent: SentDraft,
  operation: string,
  result: unknown,
): Promise<void> {
  const updated = await rows<Pick<DraftRow, "id" | "project_id" | "case_id">>(
    ctx.tx,
    sql`UPDATE drafts SET status = 'sent', resolved_at = ${ctx.now}, resolved_by_actor_id = ${ctx.actor.id},
          sent_channel = ${ctx.channel}, result = ${jsonb(result ?? null)}
        WHERE id = ${sent.id} AND status = 'open' RETURNING id, project_id, case_id`,
  );
  const [row] = updated;
  if (!row) throw new ServiceError("conflict", "This draft was already sent or discarded.");
  await recordOutcome(ctx.tx, row.id, ctx.actor.id);
  await recordEvent(ctx, row, "sent", { detail: { edited: sent.edited } });
  await audit(ctx.tx, scopeOf(ctx), {
    kind: "draft.sent",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "draft",
    subjectId: sent.id,
    detail: { operation, ...sent },
  });
}

/** The caller of a sent Draft's act: the person, on `web`, naming the Draft. */
export const sendingCaller = (caller: CallerContext, sent: SentDraft): CallerContext => ({
  ...caller,
  idempotencyKey: `draft:${sent.id}`,
  draft: sent,
});

/**
 * Sets aside the caller's open Drafts among `ids`, each told as superseded: the one writer of that
 * status, for a decision made directly and a newer brief alike (static review A2).
 */
export async function supersedeDrafts(
  ctx: OperationContext,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const set = await rows<Pick<DraftRow, "id" | "project_id" | "case_id">>(
    ctx.tx,
    sql`UPDATE drafts SET status = 'superseded', resolved_at = ${ctx.now}, resolved_by_actor_id = ${ctx.actor.id}
         WHERE id = ANY(${uuidArray([...ids])}) AND owner_actor_id = ${ctx.actor.id} AND status = 'open'
         RETURNING id, project_id, case_id`,
  );
  for (const row of set) await recordEvent(ctx, row, "superseded");
}

/**
 * A person's own decision supersedes their open Draft of it (ADR 0013, section 5; static review A9):
 * when they decide or reconfirm directly, not by sending the Draft, their open Draft on that
 * Requirement or Decision is superseded in the decision's own transaction, and their pages told.
 */
export async function supersedeOwnDrafts(
  ctx: OperationContext,
  operation: string,
  input: Record<string, unknown>,
): Promise<void> {
  // A preview decides nothing, so it sets no Draft aside: the case panel previews the very
  // decision a Draft prefills before its person sends it.
  if ((operation !== "decide" && operation !== "reconfirm") || ctx.draft || ctx.dryRun) return;
  const caseId = typeof input.case_id === "string" ? input.case_id : null;
  if (!caseId) return;
  const requirementId = typeof input.requirement_id === "string" ? input.requirement_id : null;
  const decisionId = typeof input.decision_id === "string" ? input.decision_id : null;
  const open = await rows<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM drafts
         WHERE owner_actor_id = ${ctx.actor.id} AND status = 'open' AND case_id = ${caseId}
           AND operation IN ('decide', 'reconfirm')
           AND (input->>'requirement_id' = ${requirementId} OR input->>'decision_id' = ${decisionId})`,
  );
  await supersedeDrafts(
    ctx,
    open.map((d) => d.id),
  );
}
