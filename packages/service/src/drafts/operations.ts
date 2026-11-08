import type { ActorKind, Channel, OperationDefinition } from "@ofrecord/schemas";
import { contracts as all } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/drafts";
import { sameReviewedInput } from "@ofrecord/schemas/draft-input";
import { respan } from "@ofrecord/schemas/provenance";
import { UNDO_HOLD_MS } from "@ofrecord/schemas/undo";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import {
  databaseCode,
  invalid,
  invalidRequest,
  notFound,
  notPermitted,
  refused,
  ServiceError,
} from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { inSavepoint } from "../registry/context.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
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
  summariesOf,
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
    return { items: await summariesOf(ctx, found.items), next_cursor: found.next_cursor };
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
  scope: "own",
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
  scope: "own",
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
      await recordEvent(ctx, row, "discarded", { reason: input.reason ?? null });
      // Counted once the Undo window passed, should it stand (eow-c C8, I4).
      await countDiscard.enqueue(
        ctx.tx,
        scopeOf(ctx),
        { draft_id: row.id, owner_actor_id: ctx.actor.id, at: ctx.now.toISOString() },
        { runAt: new Date(ctx.now.getTime() + UNDO_HOLD_MS) },
      );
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
    } else if (row.status === "sent") {
      // A discarded Draft is answered as it is, and so is one its person's own decision superseded:
      // it is already resolved, and the database keeps it so (ADR 0013, section 4).
      throw new ServiceError("conflict", "This draft was already sent.");
    }
    const after = await readDraft(ctx.tx, row.id);
    return summaryOf(ctx, after);
  },
});

/**
 * Counts a discard once its Undo window has passed (wave 7, eow-c C8; interaction standard FB-1):
 * the Draft's outcome, which process health reads, is written as its person, only if the Draft is
 * still discarded, under its row lock, which `restore-draft` takes too. From then the database
 * keeps the Draft discarded (`drafts_lifecycle`).
 */
export const countDiscard = defineJobKind({
  name: "count-draft-discard",
  failure: null,
  quiet:
    "A discard's count is process health's bookkeeping, tried five times: raising it would ask a person to act on a count.",
  // One a discard, so a discard after an Undo waits its own window.
  payload: z.object({ draft_id: z.string(), owner_actor_id: z.string(), at: z.string() }),
  key: (p) => `count-draft-discard:${p.draft_id}:${p.at}`,
  maxAttempts: 5,
  leaseSeconds: 60,
  async perform(job, worker) {
    const owner = await worker.transaction((ctx) =>
      one<{ id: string; display_name: string; kind: ActorKind }>(
        ctx.tx,
        sql`SELECT id, display_name, kind FROM actors WHERE id = ${job.payload.owner_actor_id}`,
      ),
    );
    if (!owner) return;
    await worker.actingAs(
      { id: owner.id, kind: owner.kind, displayName: owner.display_name },
      async (ctx) => {
        const row = await one<{ status: string; resolved_at: Date | null }>(
          ctx.tx,
          sql`SELECT status, resolved_at FROM drafts WHERE id = ${job.payload.draft_id} FOR UPDATE`,
        );
        // Its own discard only: one undone and made again has a later job of its own (review 1).
        const same = row?.resolved_at?.toISOString() === job.payload.at;
        if (row?.status === "discarded" && same)
          await recordOutcome(ctx.tx, job.payload.draft_id, owner.id);
      },
    );
  },
});

/** Why a Draft cannot be restored: sent, or its discard no longer held. */
const NOT_RESTORABLE = {
  late: `This draft was discarded more than ${UNDO_HOLD_MS / 1000} seconds ago, so it stays discarded.`,
  sent: "This draft was sent, so there is nothing to restore.",
};

/**
 * Undoes a discard while it is held (wave 7, eow-c C8): the Draft back to open as it was, recorded
 * as a change of its own ("restored"), so the toast's Undo, and ⌘Z or the page's Restore after it
 * closes, put it back on the server. Its person's own, from OfRecord's pages.
 */
const restoreDraft = implement(contracts.restoreDraft, {
  scope: "own",
  async handler(ctx, input) {
    const row = await readDraft(ctx.tx, input.draft_id, true);
    if (row.status === "open") return summaryOf(ctx, row);
    const held =
      row.status === "discarded" &&
      row.resolved_at !== null &&
      ctx.now.getTime() - row.resolved_at.getTime() < UNDO_HOLD_MS;
    if (!held)
      throw refused({
        code: "draft-not-restorable",
        message: row.status === "discarded" ? NOT_RESTORABLE.late : NOT_RESTORABLE.sent,
      });
    try {
      await inSavepoint(ctx, (inner) =>
        inner.tx.execute(
          sql`UPDATE drafts SET status = 'open', discard_reason = NULL, resolved_at = NULL, resolved_by_actor_id = NULL
               WHERE id = ${row.id}`,
        ),
      );
    } catch (error) {
      // Its outcome was counted already: the database keeps it discarded (`drafts_lifecycle`).
      if (databaseCode(error) !== "23514") throw error;
      throw refused({ code: "draft-not-restorable", message: NOT_RESTORABLE.late });
    }
    await recordEvent(ctx, row, "restored");
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "draft.restored",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "draft",
      subjectId: row.id,
      detail: { operation: row.operation },
    });
    return summaryOf(ctx, await readDraft(ctx.tx, row.id));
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
      channel: Channel;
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
  scope: "own",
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
  restoreDraft,
  auditDraft,
];
