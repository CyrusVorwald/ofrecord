import { canonical } from "@ofrecord/engine";
import type { OperationDefinition } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/drafts";
import { contracts as all } from "@ofrecord/schemas/contracts/index";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { invalid, invalidRequest, notFound, notPermitted, ServiceError } from "../errors.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { detailOf } from "./detail.ts";
import { freeTextPaths } from "./findings.ts";
import { valueAt } from "./gateway.ts";
import { ONLY_YOU, optionalIn } from "./send.ts";
import {
  caseVersionOf,
  type DraftRow,
  isEdited,
  type Provenance,
  readDraft,
  recordEvent,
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
    const found = await rows<DraftRow>(
      ctx.tx,
      sql`SELECT id, project_id, case_id, owner_actor_id, operation, input, input_hash, amended_input, provenance, base_version,
                 drafted_via, why, decision, confirmation, changes, status, discard_reason, resolved_at, result, created_at
            FROM drafts
           WHERE owner_actor_id = ${ctx.actor.id} AND status = ${status}
             AND (${input.case_id ?? null}::uuid IS NULL OR case_id = ${input.case_id ?? null}::uuid)
           ORDER BY created_at DESC, id DESC LIMIT 200`,
    );
    const names = new Map<string, string>();
    const items = [];
    for (const row of found)
      items.push(await summaryOf(ctx, row, await caseVersionOf(ctx.tx, row.case_id), names));
    return { items };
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
 * The spans an edit keeps must each lie within its field's text as it now stands, cover it without
 * gaps or overlaps, and name a text field the Draft carries (ADR 0013, section 6).
 */
function checkedProvenance(
  given: readonly Provenance[],
  input: Record<string, unknown>,
  textFields: ReadonlySet<string>,
): Provenance[] {
  for (const p of given) {
    if (!textFields.has(p.field)) throw invalid(`${p.field} is not a text field of this draft.`);
    const length = String(valueAt(input, p.field) ?? "").length;
    let at = 0;
    for (const span of p.spans) {
      if (span.start !== at || span.end < span.start || span.end > length)
        throw invalid(`The spans of ${p.field} do not cover its text.`);
      at = span.end;
    }
    if (at !== length) throw invalid(`The spans of ${p.field} do not cover its text.`);
  }
  return [...given];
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
    const textFields = new Set([
      ...row.provenance.map((p) => p.field),
      ...freeTextPaths(op.input, input.input),
    ]);
    const provenance = checkedProvenance(input.provenance, input.input, textFields);
    const first = !isEdited(row);
    const amended = canonical(input.input) === canonical(row.input) ? null : input.input;
    await ctx.tx.execute(
      sql`UPDATE drafts SET amended_input = ${amended === null ? null : jsonb(amended)}, provenance = ${jsonb(provenance)}
          WHERE id = ${row.id}`,
    );
    if (first && amended !== null) await recordEvent(ctx, row.id, "edited");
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
      await recordEvent(ctx, row.id, "discarded", { reason: input.reason ?? null });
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
    return summaryOf(ctx, after, await caseVersionOf(ctx.tx, after.case_id));
  },
});

/**
 * An administrator's audit read of any Draft (ADR 0013, section 6): the opening is recorded first,
 * in the same transaction, and only then does the session name the Draft row-level security shows.
 */
const auditDraft = implement(contracts.auditDraft, {
  scope: "organization",
  async handler(ctx, input) {
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "draft.audit_opened",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "draft",
      subjectId: input.draft_id,
    });
    await ctx.tx.execute(sql`SELECT set_config('app.draft_audit_id', ${input.draft_id}, true)`);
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
