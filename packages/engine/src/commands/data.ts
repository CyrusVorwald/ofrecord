import { permissions } from "../evaluate/actions.ts";
import { supersedes } from "../evaluate/evidence.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { EvidenceItem } from "../state.ts";
import {
  type Applied,
  actorName,
  type CommandInput,
  type Handler,
  isRefusal,
  reanalyze,
  requirementOf,
} from "./context.ts";

type AddEvidenceInput = Extract<CommandInput, { command: "add-evidence" }>;
type SetFactInput = Extract<CommandInput, { command: "set-fact" }>;
type ReevaluateInput = Extract<CommandInput, { command: "reevaluate" }>;

/** `add-evidence` is the only path from a Document onto a Case (docs/documents.md). */
export const addEvidence: Handler<AddEvidenceInput> = {
  check(ctx) {
    if (!ctx.actor.permissions.includes(permissions.write)) {
      return refusals.permission(actorName(ctx.state, ctx.actor.id), "add evidence");
    }
    if (ctx.input.requirementId) {
      const a = requirementOf(ctx, ctx.input.requirementId);
      if (isRefusal(a)) return a;
      if (!a.applies)
        return refusals.evidenceToward(a.spec.name, statusPhrase[a.status] ?? a.status);
    }
    return null;
  },
  apply(ctx): Applied {
    const { command: _command, evidenceId, ...rest } = ctx.input;
    const item: EvidenceItem = { id: evidenceId, sequence: ctx.sequence, at: ctx.now, ...rest };
    const superseded = [...ctx.state.evidence]
      .filter((e) => !ctx.analysis.evidence.superseded.has(e.id) && supersedes(item, e))
      .sort((x, y) => y.sequence - x.sequence)[0];
    return {
      state: { ...ctx.state, evidence: [...ctx.state.evidence, item], lastSequence: ctx.sequence },
      authority: "project.write",
      ...(ctx.input.requirementId ? { requirementId: ctx.input.requirementId } : {}),
      evidence: item,
      changes: [],
      supersededDecisionIds: [],
      reopenedRequirementIds: [],
      ...(superseded ? { supersedesEvidenceId: superseded.id } : {}),
    } as Applied & { supersedesEvidenceId?: string };
  },
};

export const setFact: Handler<SetFactInput> = {
  check(ctx) {
    if (!ctx.actor.permissions.includes(permissions.write)) {
      return refusals.permission(actorName(ctx.state, ctx.actor.id), "change this case");
    }
    if (!(ctx.input.attribute in ctx.state.names.attributes))
      return refusals.unknownAttribute(ctx.input.attribute);
    return null;
  },
  apply(ctx): Applied {
    return {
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
      changes: [],
      supersededDecisionIds: [],
      reopenedRequirementIds: [],
    };
  },
};

/** Recorded only when a Record Attribute change alters applicability or affects a Decision (docs/case-model.md). */
export const reevaluate: Handler<ReevaluateInput> = {
  check() {
    return null;
  },
  apply(ctx): Applied {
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
      state: changed ? next : ctx.state,
      authority: "system",
      changes: [],
      supersededDecisionIds: [],
      reopenedRequirementIds: [],
      changed,
      changedAttributes: ctx.input.changedAttributes,
    };
  },
};
