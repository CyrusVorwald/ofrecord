import { isPerson } from "@ofrecord/engine";
import { sameReviewedInput } from "@ofrecord/schemas/draft-input";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { changesSince } from "../cases/history-names.ts";
import { loadCase } from "../cases/load-state.ts";
import { notFound, notPermitted, ServiceError } from "../errors.ts";
import { runInContext } from "../registry/context.ts";
import type {
  CallerContext,
  Executed,
  GatewayDeps,
  Operation,
  OperationContext,
} from "../registry/definition.ts";
import {
  type DraftRow,
  draftCaseStanding,
  effectiveInput,
  isEdited,
  readDraft,
  recordEvent,
  sendingCaller,
} from "./store.ts";

/**
 * Sending a Draft (ADR 0013, section 5): only the person it is for, in their own web session, runs
 * its act as themselves, with the act's confirmation and its checks at this moment. The input the
 * page showed must be the Draft's as it stands, so an approval binds to one request; a Draft whose
 * Case has moved is refused until the person reviews it again, which moves its base to now.
 */

export const STALE = "This case changed since the draft was made. Review it again.";
export const ONLY_YOU = "Only you can send this draft, from OfRecord.";

/**
 * Why a Draft whose act can no longer be taken is refused: its Case ended, or its Requirement was
 * decided meanwhile; like GitHub's stale review or Linear's conflict, it says what changed, and the
 * person may only discard it.
 */
const SUPERSEDED = {
  ended: "This case ended, so this draft can no longer be sent. Discard it.",
  decided: "This was decided since the draft was made, so it can no longer be sent. Discard it.",
} as const;

const closedSentence = {
  sent: "This draft was already sent.",
  discarded: "This draft was discarded.",
  superseded: "This draft can no longer be sent. Discard it.",
} as const;

type Run = (name: string, caller: CallerContext, input: unknown) => Promise<Executed>;

/** Whether the operation's input takes a field, absent or not. */
const takes = (op: Pick<Operation, "input">, key: string): boolean =>
  key in ((op.input as z.ZodObject).shape as Record<string, unknown>);

/** Whether a field of the operation's input may be left out, which the page then lets the person untick. */
export const optionalIn =
  (op: Pick<Operation, "input">) =>
  (key: string): boolean => {
    const field = ((op.input as z.ZodObject).shape as Record<string, z.ZodType>)[key];
    return field?.safeParse(undefined).success ?? true;
  };

/** Checks a send against the Draft as it stands, moving its base when the person reviewed it again. */
async function ready(
  ctx: OperationContext,
  asked: { draft_id: string; input: Record<string, unknown>; base_version: number | null },
): Promise<{ row: DraftRow; base: number | null; replay: boolean }> {
  const row = await readDraft(ctx.tx, asked.draft_id, true);
  // The version is the base's to hold, so an input sent without it is still the one shown.
  const shown = sameReviewedInput(asked.input, effectiveInput(row));
  if (row.status === "sent" && shown) return { row, base: row.base_version, replay: true };
  if (row.status !== "open") throw new ServiceError("conflict", closedSentence[row.status]);
  if (!shown)
    throw new ServiceError(
      "conflict",
      "This draft changed since the page showed it. Review it again.",
    );
  const { version, settled } = await draftCaseStanding(ctx.tx, row);
  // Nothing is left to act on: the person is told what changed and may only discard (X-S7).
  if (settled) {
    const loaded = row.case_id ? await loadCase(ctx, { caseId: row.case_id }) : null;
    throw new ServiceError("conflict", SUPERSEDED[settled], {
      superseded: true,
      changes:
        loaded && row.base_version !== null
          ? await changesSince(ctx, loaded, row.base_version, ctx.actor.id)
          : [],
    });
  }
  const base = row.base_version;
  if (base === null || version === null || version === base) {
    if (asked.base_version !== base) throw new ServiceError("conflict", STALE);
    return { row, base, replay: false };
  }
  // The Case moved past the base: sent only from a page that showed the Case as it now stands.
  if (asked.base_version !== version) {
    const loaded = await loadCase(ctx, { caseId: row.case_id as string });
    throw new ServiceError("conflict", STALE, {
      changes: await changesSince(ctx, loaded, base, ctx.actor.id),
    });
  }
  await ctx.tx.execute(sql`UPDATE drafts SET base_version = ${version} WHERE id = ${row.id}`);
  await recordEvent(ctx, row, "reviewed_again", { detail: { from: base, to: version } });
  return { row: { ...row, base_version: version }, base: version, replay: false };
}

export async function sendDraft(
  deps: GatewayDeps,
  caller: CallerContext,
  asked: Record<string, unknown>,
  run: Run,
): Promise<Executed> {
  if (caller.channel !== "web" || caller.magicLink || !isPerson(caller.actor.kind))
    throw notPermitted(ONLY_YOU);
  const input = asked as {
    draft_id: string;
    input: Record<string, unknown>;
    base_version: number | null;
  };
  const subject = { kind: "operation" as const, detail: { operation: "send-draft" } };
  const inContext = <T>(fn: (ctx: OperationContext) => Promise<T>) =>
    runInContext(deps, caller, { auditSubject: subject, asRequest: true }, fn);
  const { row, base, replay } = await inContext((ctx) => ready(ctx, input));
  const op = deps.operation(row.operation);
  if (!op) throw notFound("That operation does not exist.");
  let result: unknown = row.result;
  let syncId = 0;
  if (!replay) {
    const effective = effectiveInput(row);
    const sent = {
      id: row.id,
      drafted_via: row.drafted_via,
      edited: isEdited(row),
      input_hash: row.input_hash,
    };
    const executed = await run(
      row.operation,
      sendingCaller(caller, sent),
      takes(op, "expected_version") && base !== null
        ? { ...effective, expected_version: base }
        : effective,
    );
    result = executed.body;
    syncId = executed.syncId;
  }
  const draft = (await run("get-draft", caller, { draft_id: row.id })).body;
  return { status: 200, body: { draft, result }, replayed: replay, syncId };
}
