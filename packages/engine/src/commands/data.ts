import { addEvidenceRefusal, permissions } from "../evaluate/actions.ts";
import { evidenceLabel, supersedes, the } from "../evaluate/evidence.ts";
import { analyze } from "../evaluate/requirements.ts";
import { refusals, statusPhrase } from "../refusals.ts";
import type { EvidenceItem } from "../state.ts";
import {
  type Context,
  type Handler,
  type Input,
  isRefusal,
  requirementOf,
  requirePermission,
} from "./context.ts";

/** The current item a binding takes the place of: its Document's or Form's toward the same Requirement and role. */
const replaced = (ctx: Context<Input<"add-evidence">>) =>
  ctx.state.evidence.find(
    (e) => !ctx.analysis.evidence.superseded.has(e.id) && supersedes(ctx.input, e),
  );

/** `add-evidence` is the only path from a Document onto a Case (docs/documents.md). */
export const addEvidence: Handler<Input<"add-evidence">> = {
  check(ctx) {
    const denied = requirePermission(ctx, permissions.write, "add evidence");
    if (denied) return denied;
    const a = ctx.input.requirementId ? requirementOf(ctx, ctx.input.requirementId) : undefined;
    if (a && isRefusal(a)) return a;
    if (a && !a.applies) return refusals.evidenceToward(a.spec.name, statusPhrase[a.status]);
    const ineligible = a && addEvidenceRefusal(a, ctx.actor, ctx.state);
    if (ineligible) return ineligible;
    // The Version bound in its place already is no newer Version (docs/documents.md).
    const current = replaced(ctx);
    if (!current?.documentVersionId || current.documentVersionId !== ctx.input.documentVersionId)
      return null;
    return refusals.evidenceAlreadyAdded(
      the(evidenceLabel(current, ctx.state.names)),
      a?.spec.name,
    );
  },
  apply(ctx) {
    const { command, evidenceId, ...rest } = ctx.input;
    const item: EvidenceItem = { id: evidenceId, sequence: ctx.sequence, at: ctx.now, ...rest };
    const superseded = replaced(ctx);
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
    const denied = requirePermission(ctx, permissions.write, "change this case");
    if (denied) return denied;
    if (!(ctx.input.attribute in ctx.state.names.attributes))
      return refusals.unknownAttribute(ctx.input.attribute);
    return null;
  },
  apply(ctx) {
    const { attribute, value } = ctx.input;
    // A cleared value leaves no row for the entry to name, so the entry names its Attribute.
    const cleared = value === null || (Array.isArray(value) && value.length === 0);
    return {
      command: "set-fact",
      ...(cleared ? { changedAttributes: [attribute] } : {}),
      state: {
        ...ctx.state,
        facts: { ...ctx.state.facts, [attribute]: value },
        factChanges: [...ctx.state.factChanges, { attribute, sequence: ctx.sequence, at: ctx.now }],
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
    const after = analyze(next, ctx.now);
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
