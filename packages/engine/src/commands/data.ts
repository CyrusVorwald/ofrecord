import { permissions } from "../evaluate/actions.ts";
import { supersedes } from "../evaluate/evidence.ts";
import { actorName } from "../evaluate/names.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { EvidenceItem } from "../state.ts";
import { type Handler, type Input, isRefusal, reanalyze, requirementOf } from "./context.ts";

/** `add-evidence` is the only path from a Document onto a Case (docs/documents.md). */
export const addEvidence: Handler<Input<"add-evidence">> = {
  check(ctx) {
    if (!ctx.actor.permissions.includes(permissions.write)) {
      return refusals.permission(actorName(ctx.state, ctx.actor.id), "add evidence");
    }
    if (ctx.input.requirementId) {
      const a = requirementOf(ctx, ctx.input.requirementId);
      if (isRefusal(a)) return a;
      if (!a.applies) return refusals.evidenceToward(a.spec.name, statusPhrase[a.status]);
    }
    return null;
  },
  apply(ctx) {
    const { command, evidenceId, ...rest } = ctx.input;
    const item: EvidenceItem = { id: evidenceId, sequence: ctx.sequence, at: ctx.now, ...rest };
    const superseded = [...ctx.state.evidence]
      .filter((e) => !ctx.analysis.evidence.superseded.has(e.id) && supersedes(item, e))
      .sort((x, y) => y.sequence - x.sequence)[0];
    return {
      command,
      state: { ...ctx.state, evidence: [...ctx.state.evidence, item], lastSequence: ctx.sequence },
      authority: "project.write",
      ...(ctx.input.requirementId ? { requirementId: ctx.input.requirementId } : {}),
      evidence: item,
      ...(superseded ? { supersedesEvidenceId: superseded.id } : {}),
    };
  },
};

export const setFact: Handler<Input<"set-fact">> = {
  check(ctx) {
    if (!ctx.actor.permissions.includes(permissions.write)) {
      return refusals.permission(actorName(ctx.state, ctx.actor.id), "change this case");
    }
    if (!(ctx.input.attribute in ctx.state.names.attributes))
      return refusals.unknownAttribute(ctx.input.attribute);
    return null;
  },
  apply(ctx) {
    return {
      command: "set-fact",
      state: {
        ...ctx.state,
        facts: { ...ctx.state.facts, [ctx.input.attribute]: ctx.input.value },
        factChanges: [
          ...ctx.state.factChanges,
          { attribute: ctx.input.attribute, sequence: ctx.sequence, at: ctx.now },
        ],
        lastSequence: ctx.sequence,
      },
      authority: "project.write",
    };
  },
};

/** Recorded only when a Record Attribute change alters applicability or affects a Decision (docs/case-model.md). */
export const reevaluate: Handler<Input<"reevaluate">> = {
  check() {
    return null;
  },
  apply(ctx) {
    const next = {
      ...ctx.state,
      facts: { ...ctx.state.facts, ...ctx.input.facts },
      factChanges: [
        ...ctx.state.factChanges,
        ...ctx.input.changedAttributes.map((attribute) => ({
          attribute,
          sequence: ctx.sequence,
          at: ctx.now,
        })),
      ],
      lastSequence: ctx.sequence,
    };
    const after = reanalyze(next, ctx.now);
    const changed = [...after.requirements.values()].some((a) => {
      const before = ctx.analysis.requirements.get(a.id);
      if (!before) return true;
      return (
        before.applies !== a.applies || before.decisions.affected.size !== a.decisions.affected.size
      );
    });
    return {
      command: "reevaluate",
      state: changed ? next : ctx.state,
      authority: "system",
      changed,
      changedAttributes: ctx.input.changedAttributes,
    };
  },
};
