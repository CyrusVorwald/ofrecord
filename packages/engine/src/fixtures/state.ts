import type { ProcessDefinition, Refusal, Requirement } from "@ofrecord/schemas";
import type { WorkingCalendar } from "../calendar.ts";
import { type CommandInput, run } from "../commands/run.ts";
import { HOUR_MS } from "../dates.ts";
import { conditionId, provideOf, verifyOf } from "../evaluate/conditions.ts";
import type { HistorySentenceEntry } from "../history-sentence.ts";
import type {
  Actor,
  CaseState,
  Change,
  Decision,
  EvidenceItem,
  PolicyVersion,
  Reassignment,
} from "../state.ts";
import { names, purchaseRequest } from "./purchase-request.ts";

/** Deterministic Case state builders for tests. Sequences and instants advance one at a time. */
const t0 = new Date("2026-05-01T09:00:00Z");
export const at = (sequence: number): Date => new Date(t0.getTime() + sequence * HOUR_MS);

export const policies: PolicyVersion[] = [
  {
    slug: "procurement-policy",
    name: "Procurement policy",
    versionId: "pp-v2",
    versionNumber: 2,
    effectiveFrom: new Date("2025-01-01T00:00:00Z"),
  },
  {
    slug: "procurement-policy",
    name: "Procurement policy",
    versionId: "pp-v1",
    versionNumber: 1,
    effectiveFrom: new Date("2020-01-01T00:00:00Z"),
    effectiveUntil: new Date("2025-01-01T00:00:00Z"),
  },
  {
    slug: "delegation-of-authority",
    name: "Delegation of authority",
    versionId: "doa-v1",
    versionNumber: 1,
    effectiveFrom: new Date("2020-01-01T00:00:00Z"),
  },
];

const eligibility: Record<string, string[]> = {
  documents: ["ana"],
  budget: ["sam"],
  legal: ["lee"],
  approval: ["kim", "ana"],
};

export function caseWith(
  patch: Partial<CaseState> & { definition?: ProcessDefinition } = {},
): CaseState {
  return {
    definition: purchaseRequest,
    facts: { amount: 30000 },
    factChanges: [],
    evidence: [],
    decisions: [],
    changes: [],
    reassignments: [],
    openedAt: { documents: at(1), budget: at(1), legal: at(1), approval: at(1) },
    policies,
    eligibility,
    plannable: {},
    escalationEligibility: {},
    delegations: [],
    names,
    lastSequence: 1,
    ...patch,
  };
}

/**
 * Who may act on each Requirement of `definition`, by `holders` of an assignment policy: each
 * Requirement and each first Condition an Outcome may set eligible to its policy's people, each
 * discretionary one plannable by its Roles' holders, and each escalation's people named.
 */
export function staffedBy(
  definition: ProcessDefinition,
  holders: (policy: Requirement["assignment"]) => string[],
): Pick<CaseState, "eligibility" | "plannable" | "escalationEligibility"> {
  const each = (f: (r: Requirement) => string[]) =>
    Object.fromEntries(definition.requirements.map((r) => [r.id, f(r)]));
  return {
    eligibility: {
      ...each((r) => holders(r.assignment)),
      ...Object.fromEntries(
        definition.requirements.flatMap((r) =>
          (r.outcomes ?? []).flatMap(({ condition: c }) =>
            c
              ? [
                  [provideOf(conditionId(r.id, 1)), holders(c.owner)],
                  [verifyOf(conditionId(r.id, 1)), holders(c.verifier)],
                ]
              : [],
          ),
        ),
      ),
    },
    plannable: each((r) => (r.plannableBy ?? []).flatMap((role) => holders({ role }))),
    escalationEligibility: each((r) => (r.escalation ? holders(r.escalation.to) : [])),
  };
}

let ids = 0;
const nextId = (prefix: string): string => `${prefix}-${++ids}`;

export function decision(
  sequence: number,
  requirementId: string,
  deciderId: string,
  patch: Partial<Decision> = {},
): Decision {
  return {
    id: nextId("d"),
    sequence,
    at: at(sequence),
    kind: "decide",
    requirementId,
    actorId: deciderId,
    deciderId,
    outcome: "Approve",
    effect: "satisfies",
    evidenceIds: [],
    policyVersionIds: [],
    authority: "eligibility",
    ...patch,
  };
}

export function reconfirmation(
  sequence: number,
  decisionId: string,
  requirementId: string,
  deciderId: string,
  evidenceIds: string[] = [],
): Decision {
  return {
    ...decision(sequence, requirementId, deciderId),
    kind: "reconfirm",
    outcome: "Reconfirm",
    reconfirmsDecisionId: decisionId,
    evidenceIds,
  };
}

export function document(
  sequence: number,
  requirementId: string | undefined,
  documentId: string,
  version: string,
  patch: Partial<EvidenceItem> = {},
): EvidenceItem {
  return {
    id: nextId("e"),
    sequence,
    at: at(sequence),
    kind: "document",
    ...(requirementId ? { requirementId } : {}),
    documentId,
    documentVersionId: version,
    documentCurrentVersionId: version,
    documentTypeSlug: "quote",
    ...patch,
  };
}

type ChangeInput<C = Change> = C extends Change
  ? Omit<C, "sequence" | "at" | "by"> & { by?: string }
  : never;

export function change(sequence: number, c: ChangeInput): Change {
  return { by: "kim", ...c, sequence, at: at(sequence) } as Change;
}

export function reassignment(
  sequence: number,
  requirementId: string,
  actorIds: string[] | null,
): Reassignment {
  return { requirementId, actorIds, sequence, at: at(sequence) };
}

export const actors = {
  ana: {
    id: "ana",
    kind: "member",
    permissions: ["project.read", "project.write", "project.assignments.complete"],
  },
  sam: {
    id: "sam",
    kind: "member",
    permissions: ["project.read", "project.write", "project.assignments.complete"],
  },
  lee: {
    id: "lee",
    kind: "member",
    permissions: ["project.read", "project.write", "project.assignments.complete"],
  },
  kim: {
    id: "kim",
    kind: "member",
    permissions: [
      "project.read",
      "project.write",
      "project.assignments.complete",
      "project.assignments.manage",
      "project.route",
      "project.waive",
    ],
  },
  system: { id: "system", kind: "system", permissions: [] },
} satisfies Record<string, Actor>;

/** A command that must succeed: `okAt(now)(state, input, actor)` runs it at `now` unless told when. */
export const okAt =
  (fallback: Date) =>
  (state: CaseState, input: CommandInput, actor: Actor, when = fallback) => {
    const r = run(state, input, actor, when);
    if (!r.ok) throw new Error(`refused: ${r.refusal.message}`);
    return r;
  };

/**
 * A run's history entry as `get-case-history` reads it, by `actorId`, in version `pv1` from the
 * web, for its sentence.
 */
export const historyEntryOf = (
  r: ReturnType<ReturnType<typeof okAt>>,
  actorId = "system",
): HistorySentenceEntry => ({
  command: r.entry.command,
  process_version_id: "pv1",
  requirement_id: r.entry.requirementId ?? null,
  decision_id: null,
  attribute_value_id: null,
  actor_id: actorId,
  authority: r.entry.authority,
  on_behalf_of_actor_id: null,
  channel: "web",
  reason: r.entry.reason ?? null,
  milestones_before: r.entry.milestonesBefore,
  milestones_after: r.entry.milestonesAfter,
  open_requirements_after: [],
  milestone_names_after: [],
  evidence_ids: [],
  detail: r.entry.detail,
});

/** A decision, with an id of its own. */
export const decide = (
  requirementId: string,
  outcome: string,
  more: Partial<Extract<CommandInput, { command: "decide" }>> = {},
): CommandInput => ({
  command: "decide",
  requirementId,
  decisionId: nextId("decision"),
  outcome,
  ...more,
});

/**
 * A file of `documentTypeSlug` added toward a Requirement, or toward none, its own Document; with
 * `id`, its evidence id and the Document's are fixed, else new.
 */
export const upload = (
  requirementId: string | undefined,
  documentTypeSlug: string,
  id = nextId("upload"),
): Extract<CommandInput, { command: "add-evidence" }> => ({
  command: "add-evidence",
  evidenceId: id,
  kind: "document",
  ...(requirementId ? { requirementId } : {}),
  documentId: `doc-${id}`,
  documentVersionId: `v-${id}`,
  documentCurrentVersionId: `v-${id}`,
  documentTypeSlug,
});

/** The refusal `run` answers, at `now` unless told, failing the test if it accepts. */
export const refusedAt =
  (now: Date) =>
  (state: CaseState, input: CommandInput, actor: Actor, when = now): Refusal => {
    const r = run(state, input, actor, when);
    if (r.ok) throw new Error(`expected a refusal of ${input.command}`);
    return r.refusal;
  };

/** The working calendar of an Organization in New York: weekdays, US federal holidays. */
export const newYork: WorkingCalendar = {
  timeZone: "America/New_York",
  workingDays: [1, 2, 3, 4, 5],
  holidays: "us_federal",
};
