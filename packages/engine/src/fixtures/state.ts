import type { ProcessDefinition } from "@ofrecord/schemas";
import type {
  Actor,
  CaseState,
  Change,
  Decision,
  EvidenceItem,
  Fact,
  PolicyVersion,
  Reassignment,
} from "../state.ts";
import { names, purchaseRequest } from "./purchase-request.ts";

/** Deterministic Case state builders for tests. Sequences and instants advance one at a time. */
export const t0 = new Date("2026-05-01T09:00:00Z");
export const at = (sequence: number): Date => new Date(t0.getTime() + sequence * 3_600_000);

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

export const eligibility: Record<string, string[]> = {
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
    names,
    lastSequence: 1,
    ...patch,
  };
}

let ids = 0;
export const nextId = (prefix: string): string => `${prefix}-${++ids}`;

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

export const facts = (f: Record<string, Fact>): Record<string, Fact> => f;
