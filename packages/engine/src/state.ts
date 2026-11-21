import type {
  ActorKind,
  AttributeTypeName,
  Authority,
  Check,
  CheckAnswer,
  ChecksCeiling,
  EvidenceKind,
  FormField,
  HistoryChange,
  OutcomeEffect,
  PermissionName,
  ProcessDefinition,
  Requirement,
  ReturnAskAbout,
} from "@ofrecord/schemas";
import type { NumberFormat } from "@ofrecord/schemas/number-format";
import type { WorkingCalendar } from "./calendar.ts";

export type Scalar = number | string | boolean;
export type Fact = Scalar | null | Scalar[];

export interface EvidenceItem {
  id: string;
  sequence: number;
  at: Date;
  kind: EvidenceKind;
  requirementId?: string;
  role?: string;
  documentId?: string;
  documentVersionId?: string;
  documentTypeSlug?: string;
  /** The Document's current Version; differs from `documentVersionId` when the bound Version is stale. */
  documentCurrentVersionId?: string;
  /** Set when the bound Version's item changed at its source provider after it was fetched. */
  sourceChanged?: true;
  /** Set when the Document is archived, so a new file is not made its next Version. */
  documentArchived?: true;
  /** The Actor who added it: an External Participant's file versions only their own Document (2). */
  addedBy?: string;
  formId?: string;
  /** The Form's slug, which `requires.forms` names (2). */
  formSlug?: string;
  formResponseId?: string;
  /** The SHA-256 of the bound Version's bytes, by which the same file bound again is known (A). */
  fileSha256?: string;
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
  effect: OutcomeEffect;
  rationale?: string;
  evidenceIds: string[];
  policyVersionIds: string[];
  dueAt?: Date;
  authority: Authority;
  reconfirmsDecisionId?: string;
  /**
   * On a Return, what each of its asks is about (A; docs/assisted-submission.md, Return asks): a
   * document ask stays missing toward the Requirement it reopened until a new file answers it.
   */
  asks?: ReturnAskAbout[];
}

/**
 * A change recorded in the case history, as the engine holds it: the schema's `HistoryChange` with
 * `at` as an instant. The union is defined once, in schemas; `Change` is derived from it so a kind
 * added there is a kind here.
 */
type WithInstant<T> = T extends { at: string } ? Omit<T, "at"> & { at: Date } : never;
export type Change = WithInstant<HistoryChange>;

export interface Reassignment {
  requirementId: string;
  /** Null returns the Requirement to its assignment policy. */
  actorIds: string[] | null;
  /** Taken or given back by the person asked, recorded under `eligibility` (2). */
  byClaim?: boolean;
  sequence: number;
  at: Date;
}

/**
 * A delegation of the Project as stored (2; docs/case-model.md, Authority): `from` lets `to` decide
 * Requirements of `kinds` on their behalf from `startsAt` until `endsAt`, unless revoked. The engine
 * decides by `now` which hold.
 */
export interface Delegation {
  from: string;
  to: string;
  kinds: Requirement["kind"][];
  startsAt: Date;
  endsAt: Date;
  revokedAt?: Date;
  /** The IANA time zone its days were named in, which its sentence says them in; UTC when absent (wave 7). */
  timeZone?: string;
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
  /** Form names by slug, for the forms a Requirement asks for (2). */
  forms: Record<string, string>;
  /** The Case's Project, which "You hold the Approver role in Purchasing." names. */
  project?: string;
  /** The Party Records a Requirement's `partyAttribute` names, by id, their display names (2). */
  parties?: Record<string, string>;
  /**
   * How a fact of a number or currency Attribute is said, by slug: an amount exact with its
   * currency, a number at its decimal places (DECISIONS.md, decimal places); absent, as it is.
   */
  formats?: Record<string, NumberFormat>;
}

/**
 * Everything the engine reads about one Case (docs/case-model.md, Evaluation). The service assembles
 * it from the tables; nothing here is a stored projection. Items with a `sequence` are history-derived
 * events in the order they happened.
 */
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
  /**
   * Service-resolved Actor ids per discretionary Requirement holding a Role its `plannableBy` names,
   * who may add it without `project.route` (2; docs/case-model.md, Authority).
   */
  plannable: Record<string, string[]>;
  /** Service-resolved Actor ids each Requirement's escalation names; the engine decides by `now` when they join. */
  escalationEligibility: Record<string, string[]>;
  /**
   * Service-resolved Actor ids per Requirement its fallback names; the engine asks them when
   * separation of duties leaves too few to decide (docs/process-definition.md, Separation of duties).
   */
  fallbackEligibility?: Record<string, string[]>;
  /** The Project's delegations, every one, held or not (2). */
  delegations: Delegation[];
  names: Names;
  lastSequence: number;
  /**
   * The Actor who submitted the case (started it), whom `distinctFromSubmitter` bars; absent when
   * the service does not say, as for a preview of a case not yet started.
   */
  submitterId?: string;
  /** The Organization's working calendar; absent, deadlines count in UTC, every day a working day. */
  calendar?: WorkingCalendar;
  /**
   * Service-resolved External Participants this case asks for an access code who hold none they
   * can use, unset or locked, so their asks wait for it (wave 7); absent, none.
   */
  withoutCode?: string[];
}

export interface Actor {
  id: string;
  /** `check`: the Actor every Check of the Organization decides as (docs/assisted-submission.md, Deciding). */
  kind: ActorKind;
  permissions: PermissionName[];
}

/** What `verify` needs to know exists (docs/process-definition.md, `unknown-reference`). */
export interface References {
  roles: string[];
  forms: string[];
  policies: { slug: string; name: string }[];
  /**
   * `multiValue`: the Attribute holds several values, which a Check compares as a list; `party`: a
   * `record_reference` to the built-in Party Object, which `partyAttribute` names (2); `hasDefault`:
   * a new Record takes a value for it when none is given, so a case starts with it; `watched`: the
   * single audit watch fills it without a person, where the watch starts this Process; `own`: the
   * Process's own, set on a case by hand, never from the intake (wave 7).
   */
  attributes: {
    slug: string;
    name: string;
    type: AttributeTypeName;
    multiValue?: boolean;
    party?: boolean;
    hasDefault?: boolean;
    watched?: boolean;
    own?: boolean;
  }[];
  members: string[];
  documentTypes: { slug: string; name: string }[];
  /** The Apps installed in the Project, which a requirement asks by slug and its sentence names. */
  apps?: { slug: string; name: string }[];
  /** What the Check findings need about the deployment; absent, no Check runs. */
  checks?: CheckEnvironment;
  /**
   * Each Form's fields, which a Check reads, and the intake Form's, which say what a case starts
   * with; a Form not listed has its field reads, and an intake its facts, left unverified.
   */
  formFields?: FormReference[];
  /**
   * The parts earlier versions of the Process gave each id of a kind that the version a draft is
   * edited from does not have, oldest first; a part of that kind takes the id again only as one of
   * them, exactly (docs/process-definition.md, Versioning). Absent for a new Process.
   */
  /**
   * The slugs of the Forms and Policies the Project could name that are archived (wave 7, AU-4):
   * a definition that names one is told it is archived, not that it does not exist.
   */
  archived?: string[];
  /**
   * Whom a Role pool on each Role asks in the Project, by Actor id, and who may start a case there,
   * read on `asOf` (wave 7, AU-8): with it, verification counts who could decide each review and
   * approval today, in place of saying that it is not verified. Absent, nothing is counted.
   */
  roleHolders?: { asOf: Date; byRole: Record<string, string[]>; starters: string[] };
  retiredParts?: Partial<
    Record<"requirements" | "stages" | "milestones", Record<string, { name: string }[]>>
  >;
}

export type CheckSetting = Check["setting"];

/** The typed-decision adapter as it describes itself (docs/assisted-submission.md, model port). */
interface CheckModel {
  answerTypes: CheckAnswer["type"][];
  reportsConfidence: boolean;
}

/** What verification reads about this deployment's Checks (docs/assisted-submission.md). */
export interface CheckEnvironment {
  /** The lower of the Organization's and the profile's `checks_ceiling`. */
  ceiling: ChecksCeiling;
  /** Null when the deployment has no typed-decision adapter. */
  model: CheckModel | null;
  /** Each Check's setting in the current version, by id; a new Check is absent. */
  current: Record<string, CheckSetting>;
  /** Each Check's scored runs and the hits among them, by id; absent is none. */
  figures: Record<string, { hits: number; scored: number }>;
}

/** A Form's current fields; `attribute`, where a field saves its answer when a response starts a case. */
export interface FormReference {
  slug: string;
  name: string;
  fields: Pick<FormField, "slug" | "label" | "type" | "attribute">[];
}
