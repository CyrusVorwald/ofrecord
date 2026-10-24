import type { OperationDefinition } from "@ofrecord/schemas";
import { contracts as all } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/drafts";
import { sameReviewedInput } from "@ofrecord/schemas/draft-input";
import { respan } from "@ofrecord/schemas/provenance";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { invalid, invalidRequest, notFound, notPermitted, ServiceError } from "../errors.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { detailOf } from "./detail.ts";
import { freeTextPaths } from "./findings.ts";
import { valueAt } from "./gateway.ts";
import { ONLY_YOU, optionalIn } from "./send.ts";
import {
  type DraftRow,
  draftColumns,
  effectiveInput,
  isEdited,
  type Provenance,
  readDraft,
  recordEvent,
  recordOutcome,
  type Standing,
  standingOf,
  standingsOf,
  summaryOf,
} from "./store.ts";
import { isGatedChannel } from "./tiers.ts";

/**
 * A person's own Drafts (ADR 0013, sections 4 and 5): listed, read, edited, and discarded by their
 * owner; sent through `send-draft` (send.ts); opened for audit by an administrator, every opening
 * recorded. Row-level security shows a Draft to its owner alone.
 */

const contractOf = new Map<string, OperationDefinition>(all.map((c) => [c.name, c]));
const opOf = (name: string) => {
  const found = contractOf.get(name);
  if (!found) throw notFound("That operation does not exist.");
  return found;
};

/** Only the person's own session in OfRecord edits their Draft, so an edit is theirs in the spans. */
const fromOwnSession = (ctx: OperationContext) => {
  if (ctx.channel !== "web") throw notPermitted(ONLY_YOU.replace("send", "edit"));
};

const listDrafts = implement(contracts.listDrafts, {
  scope: "handler",
  async handler(ctx, input) {
    const status = input.status ?? "open";
    // Newest first, a page at a time by its keyset, as every other list (wave 5 DT-11).
    const found = await pagedRowsBy<DraftRow>(
      ctx.tx,
      input,
      {
        name: contracts.listDrafts.name,
        direction: "desc",
        keys: [instantKey(sql`created_at`), idKey(sql`id`)],
      },
      (p) =>
        sql`SELECT ${draftColumns}${p.keys} FROM drafts
             WHERE owner_actor_id = ${ctx.actor.id} AND status = ${status}
               AND (${input.case_id ?? null}::uuid IS NULL OR case_id = ${input.case_id ?? null}::uuid)
               AND ${p.after} ${p.tail}`,
    );
    // Every Draft's Case read once, and its status derived as every other read derives it (X-N7).
    const standings = await standingsOf(ctx.tx, found.items);
    const names = new Map<string, string>();
    const items = [];
    for (const row of found.items)
      items.push(await summaryOf(ctx, row, standings.get(row.id) as Standing, names));
    return { items, next_cursor: found.next_cursor };
  },
});

const getDraft = implement(contracts.getDraft, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await readDraft(ctx.tx, input.draft_id);
    return detailOf(ctx, row, optionalIn(opOf(row.operation)));
  },
});

/**
 * Who wrote which part of each text after the person's edit, worked out on the server from the
 * spans stored over the text before it (wave 5 static review A8): what the edit kept at either end
 * keeps its writer, and what it changed is the person's. A client never states its own spans, so
 * no client can relabel the model's words as the person's.
 */
function editedProvenance(
  row: DraftRow,
  op: OperationDefinition,
  edited: Record<string, unknown>,
): Provenance[] {
  const before = effectiveInput(row);
  const fields = new Set([
    ...row.provenance.map((p) => p.field),
    ...freeTextPaths(op.input, edited),
  ]);
  return [...fields].flatMap((field) => {
    const now = valueAt(edited, field);
    if (typeof now !== "string") return [];
    const prior = row.provenance.find((p) => p.field === field)?.spans ?? [];
    return [{ field, spans: respan(String(valueAt(before, field) ?? ""), now, prior) }];
  });
}

const updateDraft = implement(contracts.updateDraft, {
  scope: "handler",
  async handler(ctx, input) {
    fromOwnSession(ctx);
    const row = await readDraft(ctx.tx, input.draft_id, true);
    if (row.status !== "open")
      throw new ServiceError("conflict", "This draft was already sent or discarded.");
    const op = opOf(row.operation);
    // The person edits what the drafter proposed and may leave fields out, never add one.
    const added = Object.keys(input.input).find((k) => !(k in row.input));
    if (added) throw invalid(`${added} is not a field of this draft.`);
    const parsed = op.input.safeParse(input.input);
    if (!parsed.success) throw invalidRequest(parsed.error, op.input);
    const provenance = editedProvenance(row, op, input.input);
    const first = !isEdited(row);
    // Kept unchanged, the version aside, it is the drafter's still, and no edit is recorded.
    const amended = sameReviewedInput(input.input, row.input) ? null : input.input;
    await ctx.tx.execute(
      sql`UPDATE drafts SET amended_input = ${amended === null ? null : jsonb(amended)}, provenance = ${jsonb(provenance)}
          WHERE id = ${row.id}`,
    );
    if (first && amended !== null) await recordEvent(ctx, row, "edited");
    return detailOf(ctx, await readDraft(ctx.tx, row.id), optionalIn(op));
  },
});

/**
 * Whether the caller may withdraw the Draft (wave 5 exploratory X-S6): its person always; an
 * outside client only a Draft it made itself, on its own channel, and never a judgement's, which is
 * held "until that person sends or discards it" (ADR 0013, section 4).
 */
function mayDiscard(ctx: OperationContext, row: DraftRow): boolean {
  if (!isGatedChannel(ctx.channel)) return true;
  return row.drafted_via === ctx.channel && !row.why.includes("judgement");
}

const discardDraft = implement(contracts.discardDraft, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await readDraft(ctx.tx, input.draft_id, true);
    if (!mayDiscard(ctx, row))
      throw notPermitted(
        row.why.includes("judgement")
          ? "Only you can discard a review or approval waiting for you, in OfRecord."
          : "Only you can discard a draft another client made, in OfRecord.",
      );
    if (row.status === "open") {
      await ctx.tx.execute(
        sql`UPDATE drafts SET status = 'discarded', discard_reason = ${input.reason ?? null},
              resolved_at = ${ctx.now}, resolved_by_actor_id = ${ctx.actor.id}
            WHERE id = ${row.id}`,
      );
      await recordOutcome(ctx.tx, row.id, ctx.actor.id);
      await recordEvent(ctx, row, "discarded", { reason: input.reason ?? null });
      await audit(ctx.tx, scopeOf(ctx), {
        kind: "draft.discarded",
        actorId: ctx.actor.id,
        channel: ctx.channel,
        subjectKind: "draft",
        subjectId: row.id,
        detail: {
          operation: row.operation,
          reason_given: input.reason !== undefined,
          ...(ctx.permission ? { rule: ctx.permission.rule } : {}),
        },
      });
    } else if (row.status !== "discarded") {
      throw new ServiceError("conflict", "This draft was already sent.");
    }
    const after = await readDraft(ctx.tx, row.id);
    return summaryOf(ctx, after, await standingOf(ctx.tx, after));
  },
});

/**
 * An administrator's audit read of any Draft (ADR 0013, section 6): the session names the Draft
 * row-level security then shows, and the very next statement records the opening, reading the
 * Draft's owner as the person it was done to; the Draft itself is read only after, in the same
 * transaction, so a read and its record commit or roll back together.
 */
const auditDraft = implement(contracts.auditDraft, {
  scope: "organization",
  async handler(ctx, input) {
    // The session names the Draft first, so the statement that records the opening reads its owner,
    // the person it was done to (owner, 22 October); nothing else is read before the record exists.
    await ctx.tx.execute(sql`SELECT set_config('app.draft_audit_id', ${input.draft_id}, true)`);
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "draft.audit_opened",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "draft",
      subjectId: input.draft_id,
      affected: { draftOwnerOf: input.draft_id },
    });
    const row = await readDraft(ctx.tx, input.draft_id);
    const events = await rows<{
      kind: string;
      actor_id: string;
      channel: string;
      reason: string | null;
      created_at: Date;
    }>(
      ctx.tx,
      sql`SELECT kind, actor_id, channel, reason, created_at FROM draft_events WHERE draft_id = ${row.id} ORDER BY created_at, id`,
    );
    return {
      ...(await detailOf(ctx, row, optionalIn(opOf(row.operation)))),
      owner_actor_id: row.owner_actor_id,
      events: events.map((e) => ({
        kind: e.kind,
        actor_id: e.actor_id,
        channel: e.channel,
        reason: e.reason,
        at: e.created_at.toISOString(),
      })),
    };
  },
});

/** Answered by `execute` through send.ts, which runs the act in its own transaction. */
const sendDraft = implement(contracts.sendDraft, {
  scope: "handler",
  handler() {
    return Promise.reject(invalid("A draft is sent through the registry."));
  },
});

export const draftOperations = [
  listDrafts,
  getDraft,
  updateDraft,
  sendDraft,
  discardDraft,
  auditDraft,
];
