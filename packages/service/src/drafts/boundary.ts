import { gateApp } from "../apps/gate.ts";
import { audit } from "../audit/log.ts";
import { consumeMagicLink } from "../auth/magic-links.ts";
import type { Boundary, OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { laterHere, outsideHere, supersededHere } from "./findings.ts";
import { gateway } from "./gateway.ts";
import { effectRecord } from "./rules.ts";
import { sendDraft } from "./send.ts";
import { markSent, supersedeOwnDrafts } from "./store.ts";

/**
 * What the record keeps of an act the gateway let through or a sent Draft ran, in the act's own
 * transaction (ADR 0013, sections 6 and 9; ADR 0017, section 7): the rule that decided it and
 * every rule that matched, on the act's channel; or the Draft marked sent, naming it.
 */
async function settle(
  ctx: OperationContext,
  operation: string,
  input: Record<string, unknown>,
  body: unknown,
): Promise<void> {
  if (ctx.permission)
    await audit(ctx.tx, scopeOf(ctx), {
      kind: effectRecord.act,
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "operation",
      detail: { operation, ...ctx.permission },
    });
  if (ctx.draft) await markSent(ctx, ctx.draft, operation, body);
  else await supersedeOwnDrafts(ctx, operation, input);
}

/** What a rehearsal's transaction caused: now, and in the re-evaluations it queued. */
async function found(ctx: OperationContext) {
  const later = await laterHere(ctx);
  return {
    superseded: (await supersededHere(ctx.tx)) || later.undoes,
    outside: (await outsideHere(ctx)) || later.asksParty,
  };
}

/**
 * The boundary stages the registry's executor runs (registry/definition.ts, `Boundary`): an App's
 * floor, the gateway, sending a Draft, what a rehearsal caused, the record of an act, and an
 * emailed link's use.
 */
export const boundary: Boundary = {
  floor: gateApp,
  gate: gateway,
  send: sendDraft,
  found,
  settle,
  useLink: consumeMagicLink,
};
