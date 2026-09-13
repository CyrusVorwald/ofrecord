import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";

/**
 * Everything the engine reads about one Case (docs/case-model.md, Evaluation). The service assembles
 * it from the tables; nothing here is a stored projection. Items with a `sequence` are history-derived
 * events in the order they happened.
 */
export type Scalar = number | string | boolean;
export type Fact = Scalar | null | Scalar[];

export interface EvidenceItem {
  id: string;
  sequence: number;
  at: Date;
  kind: "document" | "form_response";
  requirementId?: string;
  role?: string;
  documentId?: string;
  documentVersionId?: string;
  documentTypeSlug?: string;
  /** The Document's current Version; differs from `documentVersionId` when the bound Version is stale. */
  documentCurrentVersionId?: string;
  formId?: string;
  formResponseId?: string;
}

export interface Decision {
  id: string;
  sequence: number;
  at: Date;
  kind: "decide" | "reconfirm";
  requirementId: string;
  actorId: string;
  /** The Actor acted for when acting on behalf; otherwise the Actor. */
  deciderId: string;
  outcome: string;
  effect: "satisfies" | "returns" | "rejects";
  rationale?: string;
  evidenceIds: string[];
  policyVersionIds: string[];
  dueAt?: Date;
  authority: string;
  reconfirmsDecisionId?: string;
}

interface ChangeBase {
  sequence: number;
  at: Date;
  by: string;
  reason?: string;
}

export type Change =
  | (ChangeBase & {
      kind: "added";
      requirementId: string;
      spec?: Requirement;
      byMigration?: boolean;
    })
  | (ChangeBase & {
      kind: "removed";
      requirementId: string;
      spec?: Requirement;
      byMigration?: boolean;
    })
  | (ChangeBase & { kind: "waived"; requirementId: string; reason: string })
  | (ChangeBase & { kind: "reopened"; requirementId: string; reason: string })
  | (ChangeBase & {
      kind: "returned";
      requirementId: string;
      byRequirementId: string;
      decisionId: string;
    })
  | (ChangeBase & { kind: "migrated"; requirementIds: string[] })
  | (ChangeBase & { kind: "ended"; state: "approved" | "closed" | "rejected" });

export interface Reassignment {
  requirementId: string;
  /** Null returns the Requirement to its assignment policy. */
  actorIds: string[] | null;
  sequence: number;
  at: Date;
}

export interface PolicyVersion {
  slug: string;
  name: string;
  versionId: string;
  versionNumber: number;
  effectiveFrom: Date;
  effectiveUntil?: Date;
}

export interface Names {
  actors: Record<string, string>;
  attributes: Record<string, string>;
  documentTypes: Record<string, string>;
  documents: Record<string, string>;
  policies?: Record<string, string>;
  roles?: Record<string, string>;
}

export interface CaseState {
  definition: ProcessDefinition;
  facts: Record<string, Fact>;
  factChanges: { attribute: string; sequence: number; at: Date }[];
  evidence: EvidenceItem[];
  decisions: Decision[];
  changes: Change[];
  reassignments: Reassignment[];
  openedAt: Record<string, Date>;
  policies: PolicyVersion[];
  /** Service-resolved eligible Actor ids per Requirement. */
  eligibility: Record<string, string[]>;
  names: Names;
  lastSequence: number;
}

export interface Actor {
  id: string;
  kind: "member" | "external_participant" | "agent" | "automation" | "api_token" | "system";
  permissions: string[];
}

/** What `verify` needs to know exists (docs/process-definition.md, `unknown-reference`). */
export interface References {
  roles: string[];
  forms: string[];
  policies: { slug: string; name: string }[];
  attributes: { slug: string; name: string; type: string }[];
  members: string[];
  documentTypes: { slug: string; name: string }[];
}
