import { uuidv7 } from "@ofrecord/db/ids";
import { canonical } from "@ofrecord/engine";
import type {
  Drafted,
  DraftReason,
  DraftStatus,
  OutputOf,
  PermissionDecision,
} from "@ofrecord/schemas";
import type { listDrafts } from "@ofrecord/schemas/contracts/drafts";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { notFound, ServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import type { CallerContext, OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { jsonb, textArray } from "../sql.ts";
import { subjectOf } from "./subject.ts";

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
  spans: { start: number; end: number; by: "model" | "person" }[];
}

/** What a sent Draft's entry and audit row name (ADR 0013, section 6). */
export interface SentDraft {
  id: string;
  drafted_via: string;
  edited: boolean;
  input_hash: string;
}

const columns = sql`id, project_id, case_id, owner_actor_id, operation, input, input_hash, amended_input, provenance, base_version, drafted_via, why, decision, confirmation, changes, status, discard_reason, resolved_at, result, created_at`;

/** The hash the record keeps of a Draft's original input, in place of its text. */
export const inputHashOf = (operation: string, input: unknown) =>
  sha256Hex(canonical({ operation, input }));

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
    sql`SELECT ${columns} FROM drafts
         WHERE owner_actor_id = ${key.owner} AND drafted_via = ${key.channel}
           AND operation = ${key.operation} AND input_hash = ${key.hash} AND created_at > ${since}
         ORDER BY created_at DESC, id DESC LIMIT 1`,
  );
}

export async function readDraft(tx: Tx, id: string, lock = false): Promise<DraftRow> {
  const found = await one<DraftRow>(
    tx,
    lock
      ? sql`SELECT ${columns} FROM drafts WHERE id = ${id} FOR UPDATE`
      : sql`SELECT ${columns} FROM drafts WHERE id = ${id}`,
  );
  if (!found) throw notFound("That draft was not found.");
  return found;
}

/** What sending would run: the person's edits over the drafter's input. */
export const effectiveInput = (row: Pick<DraftRow, "input" | "amended_input">) =>
  row.amended_input ?? row.input;

export const isEdited = (row: Pick<DraftRow, "input" | "amended_input">) =>
  row.amended_input !== null && canonical(row.amended_input) !== canonical(row.input);

/** The Case's version now, or null for a Draft about no Case or one the reader cannot see. */
export async function caseVersionOf(tx: Tx, caseId: string | null): Promise<number | null> {
  if (!caseId) return null;
  const found = await one<{ version: number }>(
    tx,
    sql`SELECT version::int AS version FROM cases WHERE id = ${caseId}`,
  );
  return found?.version ?? null;
}

/** Open, or stale once the Case has passed the Draft's base. */
export const statusOf = (
  row: Pick<DraftRow, "status" | "base_version">,
  caseVersion: number | null,
): DraftStatus =>
  row.status === "open" &&
  row.base_version !== null &&
  caseVersion !== null &&
  caseVersion > row.base_version
    ? "stale"
    : row.status;

const draftUrlOf = (publicUrl: string, id: string) => `${new URL(publicUrl).origin}/drafts/${id}`;

/** Who drafted, as a label reads it: the client's name as the Organization's list has it. */
async function draftedBy(tx: Tx, channel: string): Promise<string> {
  if (channel === "assistant") return "the assistant";
  const slug = channel.replace(/^(mcp|api):/, "");
  const found = await one<{ name: string }>(
    tx,
    sql`SELECT name FROM oauth_clients WHERE slug = ${slug} ORDER BY created_at DESC LIMIT 1`,
  );
  return found?.name ?? channel;
}

/** The answer a held write gives, and a retry of it (ADR 0017, section 8). */
export function asDrafted(
  row: DraftRow,
  publicUrl: string,
  caseVersion: number | null,
): Drafted["draft"] {
  return {
    id: row.id,
    operation: row.operation,
    confirmation: row.confirmation,
    changes: row.changes,
    why: row.why,
    url: draftUrlOf(publicUrl, row.id),
    status: statusOf(row, caseVersion),
    reason: row.discard_reason,
    ...(row.status === "sent" ? { result: row.result } : {}),
  };
}

type Summary = OutputOf<typeof listDrafts>["items"][number];

export async function summaryOf(
  ctx: Pick<OperationContext, "tx" | "publicUrl">,
  row: DraftRow,
  caseVersion: number | null,
  names: Map<string, string> = new Map(),
): Promise<Summary> {
  const by = names.get(row.drafted_via) ?? (await draftedBy(ctx.tx, row.drafted_via));
  names.set(row.drafted_via, by);
  return {
    id: row.id,
    operation: row.operation,
    status: statusOf(row, caseVersion),
    confirmation: row.confirmation,
    why: row.why,
    drafted_via: row.drafted_via,
    drafted_by: by,
    edited: isEdited(row),
    project_id: row.project_id,
    case_id: row.case_id,
    subject: await subjectOf(ctx.tx, row),
    url: draftUrlOf(ctx.publicUrl, row.id),
    created_at: row.created_at.toISOString(),
  };
}

/** A new Draft and its first event, written as the person it is for. */
export async function insertDraft(
  ctx: OperationContext,
  draft: {
    operation: string;
    input: Record<string, unknown>;
    why: DraftReason[];
    decision: PermissionDecision;
    confirmation: string;
    changes: string[];
    provenance: Provenance[];
  },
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
  await ctx.tx.execute(
    sql`INSERT INTO drafts (id, organization_id, project_id, case_id, owner_actor_id, operation, input, input_hash, provenance, base_version,
          drafted_via, why, decision, confirmation, changes, status, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${projectId}, ${where ? caseId : null}, ${ctx.actor.id}, ${draft.operation},
          ${jsonb(draft.input)}, ${inputHashOf(draft.operation, draft.input)}, ${jsonb(draft.provenance)}, ${where?.version ?? null},
          ${ctx.channel}, ${textArray(draft.why)}, ${jsonb(draft.decision)}, ${draft.confirmation}, ${textArray(draft.changes)},
          'open', ${ctx.actor.id})`,
  );
  await recordEvent(ctx, id, "made");
  await audit(ctx.tx, scope, {
    kind: "draft.made",
    actorId: ctx.actor.id,
    channel: ctx.channel,
    subjectKind: "draft",
    subjectId: id,
    detail: { operation: draft.operation, why: draft.why, rule: draft.decision.rule },
  });
  return readDraft(ctx.tx, id);
}

export function recordEvent(
  ctx: Pick<OperationContext, "tx" | "actor" | "channel" | "session" | "now">,
  draftId: string,
  kind: "made" | "edited" | "reviewed_again" | "sent" | "discarded",
  extra: { reason?: string | null; detail?: Record<string, unknown> } = {},
) {
  return ctx.tx.execute(
    sql`INSERT INTO draft_events (id, organization_id, draft_id, kind, actor_id, channel, reason, detail, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${draftId}, ${kind}, ${ctx.actor.id}, ${ctx.channel},
          ${extra.reason ?? null}, ${jsonb(extra.detail ?? {})}, ${ctx.actor.id})`,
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
  const updated = await rows<{ id: string }>(
    ctx.tx,
    sql`UPDATE drafts SET status = 'sent', resolved_at = ${ctx.now}, resolved_by_actor_id = ${ctx.actor.id},
          sent_channel = ${ctx.channel}, result = ${jsonb(result ?? null)}
        WHERE id = ${sent.id} AND status = 'open' RETURNING id`,
  );
  if (updated.length === 0)
    throw new ServiceError("conflict", "This draft was already sent or discarded.");
  await recordEvent(ctx, sent.id, "sent", { detail: { edited: sent.edited } });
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
