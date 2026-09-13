# Process definition

The versioned template a Case runs under: which Requirements can apply, how each is satisfied and by whom, how they group into Stages and enable Milestones, and what changes to Evidence and facts do to prior Decisions. How a live Case is evaluated and changed is in [Case model](case-model.md).

## Schema

A Process version's `definition` holds one `ProcessDefinition`. References to Roles, Forms, Policies, Attributes, Parties, document types, and Members are by slug, name, or email, so a definition is portable and templates create what they name. Fields marked `// 2` or `// 3` are absent from the Phase 1 schema; the Phase 1 validator rejects them.

```ts
type ProcessDefinition = {
  schemaVersion: 2;
  name: string;
  description?: string;
  intake: string;                          // Form slug that starts a Case
  requirements: Requirement[];
  stages?: Stage[];
  milestones: Milestone[];
  tables?: RuleTable[];                    // 2
  impact?: ImpactPolicy;
};

type Requirement = {
  id: string;                              // stable across versions
  name: string;
  kind: "review" | "approval" | "submission" | "acknowledgement";
  description?: string;                    // shown as part of "why this is required"
  appliesWhen?: Applicability;             // absent = always applies
  dependsOn?: string[];                    // Requirement ids (satisfied or waived) or Milestone ids (reached); all must hold
  satisfiedBy: Satisfaction;
  assignment: AssignmentPolicy;
  requires?: {
    documents?: { type: string; min?: number; role?: string }[];   // document type slugs; role unique per Requirement; min default 1
    evidence?: { min: number };                                    // Evidence of any kind, typed items included
    forms?: string[];                                              // 2
  };
  cites?: string[];                        // Policy slugs; versions in force at decision time are recorded
  distinctFrom?: string[];                 // decider must differ from these Requirements' deciders
  enforcement?: "mandatory" | "standard" | "strict";   // default standard; strict is 2
  discretionary?: boolean;                 // defined but not in the initial set; added by command
  plannableBy?: string[];                  // 2: Roles that may add it; `route` always may
  outcomes?: Outcome[];                    // default by kind: Approve for review and approval, Submit for submission, Acknowledge
                                           // for acknowledgement (all satisfies); plus Return (returns) when there is something to return to
  reassignableByAssignee?: boolean;        // default true for submission and acknowledgement, false otherwise
  deadlineHours?: number;                  // from the moment the Requirement first opens
  escalation?: { afterHours: number; to: AssignmentPolicy };   // 2: an additional Assignment; never a state change
  requireSignIn?: boolean;                 // a profile default of true is a floor
};

type Satisfaction =
  | { any: true }                          // one satisfying Decision from any eligible Actor
  | { all: true }                          // one from every designated Member; `members` policy only
  | { atLeast: number }                    // n satisfying Decisions by distinct deciders
  | { eachOffice: true };                  // 2: one per office; `offices` or collect-table policy only

type AssignmentPolicy =
  | { role: string }                       // any Member holding the Role in the Project
  | { members: string[] }                  // designated Members, by email
  | { offices: string[]; role?: string }   // 2: Party slugs of kind organization
  | { partyAttribute: string }             // 2: the Party named by this Attribute on the Record
  | { table: string; role?: string }       // 2: a RuleTable naming an office, or offices under `collect`
  | { agent: string } | { automation: string };   // 3: submission and acknowledgement only

type Outcome = {
  name: string;
  effect: "satisfies" | "returns" | "rejects" | "vetoes" | "satisfies_with_condition";   // last two are 2
  returns?: string[];                      // for `returns`: Requirements reopened; default: the Requirements in dependsOn plus
                                           // the Requirements each Milestone in dependsOn or the Stage's entry Milestone requires
};

type ConditionSpec = {                     // 2: created by a `satisfies_with_condition` Decision
  text: string;
  owner: AssignmentPolicy;                 // must provide the evidence
  requires?: { evidence?: { min: number } };
  verifier: AssignmentPolicy;              // confirms it is met
  blocks: { milestone: string } | { closure: true };
};

type Stage = {
  id: string;
  name: string;
  requirements: string[];                  // each Requirement in at most one Stage
  entersWhen?: string;                     // Milestone id; absent = entered at start
  completesAt: string;                     // Milestone id
};

type Milestone = {
  id: string;
  name: string;
  requires: string[];                      // Requirement ids
  final?: "approved" | "closed";           // reaching a final Milestone ends the Case
};

type ImpactPolicy = {
  onEvidenceSuperseded?: "reconfirm" | "keep";    // default reconfirm
  onFactChange?: "reconfirm" | "keep";            // default reconfirm
  onDependencyReopen?: "reconfirm" | "keep";      // default reconfirm
  perRequirement?: { [requirementId: string]: Partial<ImpactPolicy> };
};

type Applicability =
  | { all: Test[] }
  | { any: Applicability[] }               // 2
  | { not: Applicability }                 // 2
  | { table: string; is: UnaryTests };     // 2

type Test = { attribute: string; is: UnaryTests };
type UnaryTests = "-" | UnaryTest[] | { not: UnaryTest[] };   // "-" any value; a list: at least one
type UnaryTest =
  | Literal                                                   // equals; null = not set
  | { op: "<" | "<=" | ">" | ">="; value: Literal }
  | { from: Literal; to: Literal; open?: ("from" | "to")[] }; // 2
type Literal = number | string | boolean | null | { date: string };   // date is 2

type RuleTable = {                         // 2
  id: string;
  name: string;
  inputs: { attribute: string; values?: UnaryTest[] }[];
  output: { name: string; values?: Literal[]; otherwise?: Literal };
  hit?: "unique" | "any" | "first" | "collect";              // default unique
  rules: { when: UnaryTests[]; then: Literal; reason?: string }[];
  cites?: string[];
};
```

## Meaning

Defaults are applied when a definition is verified or evaluated; the saved definition is exactly what the author wrote.

**Requirements.** An obligation, not a task; who is asked is the assignment policy. A Requirement is practicable: a person who understands it can look at the Case and say whether it is satisfied. Where it cites Policies, it is the author's interpretation of them; the engine enforces the Requirement, never the Policy.

**Applicability** is evaluated from current facts. A Requirement that stops applying is withdrawn; one that applies again returns to open, and its unsuperseded Decisions count subject to the impact policy. Tests compare a fact with a literal of the same type; text and yes/no support equality only; a fact that is not set satisfies only `null`.

**Rule tables** (Phase 2) hold shared logic. A rule matches when every `when` entry is satisfied; `otherwise` answers when none does. Each rule's `reason` appears in "why this is required".

**Satisfaction** counts unsuperseded satisfying Decisions by distinct deciders, where the decider is the Actor acted for when acting on behalf. Under `all`, the designated Members a separation-of-duties rule bars are not counted, so no one is asked who would be refused. Once satisfied, a Requirement stays satisfied under further satisfying Decisions; later Decisions are recorded and their other effects apply.

**Outcomes.** `satisfies` counts toward satisfaction. `returns` reopens the named Requirements and supersedes their Decisions; the returning Requirement stays open. `rejects` ends the Case as rejected. `vetoes` (Phase 2) blocks every Milestone requiring the Requirement, however many satisfying Decisions exist, until an override or reopen supersedes it. `satisfies_with_condition` (Phase 2) counts and creates a Condition.

**Conditions** (Phase 2) become two Requirements on the Case, both `mandatory`: the owner's submission and the verifier's acknowledgement. `blocks: closure` means every final Milestone and the `close-case` command; `rejects` is unaffected.

**Enforcement.** `mandatory`: cannot be removed; waivable under `waive` authority. `standard`: removable under `route`, waivable under `waive`. `strict` (Phase 2): neither removed nor waived.

**Stages** answer "where is this case". A Stage is active from the moment its entry Milestone is reached until its completing Milestone is reached, both derived on every evaluation. Its entry Milestone is a dependency of every Requirement in it. Completing a Stage leaves its open Requirements open.

**Milestones** are reached when every listed Requirement is satisfied, waived, or not applicable and no open Condition blocks it. A later reopen, return, veto, or reconfirmation need un-reaches one; history records both instants.

**Requirements do not repeat.** One that must be met again is reopened by `returns`, `reopen-requirement`, or the impact policy; it keeps its identity and its earlier Decisions are superseded.

**Deadlines.** A Requirement opens when it first becomes present and applicable on the Case: at start, when added, when its applicability turns true, or by migration. `due_at` is set then, from `deadlineHours`, and reset only by `reopen-requirement`; a Return does not reset it. Overdue holds while the Requirement is open, blocked, or needs reconfirmation. It is flagged and emitted, never enforced.

**Returns.** A Return reopens the Requirements it names and supersedes their Decisions; the returning Requirement stays open but is blocked until each named Requirement is satisfied or waived again, or stops applying. A Return that names a waived Requirement lifts the waiver; one that names a Requirement that does not apply changes nothing.

**Discretionary Requirements** exist on a Case only once added by command. A Milestone that lists one counts it as not applicable until then. A Requirement added by command blocks every final Milestone and `close-case` until it is satisfied, waived, or withdrawn.

**Cites** records the Policy versions in force at the decision; the decider does not supply them.

**Reason** is required on `add-requirement`, `remove-requirement`, `waive-requirement`, `reopen-requirement`, `close-case`, and `reopen-case`. Rationale on a Decision is optional for `satisfies` and required for `returns`, `rejects`, and `vetoes`.

## Example: purchase request

```json
{
  "schemaVersion": 2,
  "name": "Purchase request",
  "intake": "purchase-request",
  "requirements": [
    { "id": "documents", "name": "Quote and justification", "kind": "submission",
      "satisfiedBy": { "any": true }, "assignment": { "role": "Requester" },
      "requires": { "documents": [{ "type": "quote" }, { "type": "justification" }] } },
    { "id": "budget", "name": "Budget review", "kind": "review",
      "dependsOn": ["documents"],
      "satisfiedBy": { "any": true }, "assignment": { "role": "Finance" },
      "cites": ["procurement-policy"], "deadlineHours": 72 },
    { "id": "legal", "name": "Legal review", "kind": "review", "enforcement": "mandatory",
      "appliesWhen": { "all": [{ "attribute": "amount", "is": [{ "op": ">=", "value": 25000 }] }] },
      "dependsOn": ["documents"],
      "satisfiedBy": { "any": true }, "assignment": { "role": "Legal" },
      "cites": ["procurement-policy"] },
    { "id": "approval", "name": "Approval", "kind": "approval",
      "dependsOn": ["reviewed"],
      "satisfiedBy": { "any": true }, "assignment": { "role": "Approver" },
      "distinctFrom": ["documents"], "cites": ["delegation-of-authority"],
      "outcomes": [
        { "name": "Approve", "effect": "satisfies" },
        { "name": "Return", "effect": "returns", "returns": ["documents"] },
        { "name": "Reject", "effect": "rejects" }
      ] }
  ],
  "stages": [
    { "id": "review", "name": "Review", "requirements": ["documents", "budget", "legal"], "completesAt": "reviewed" },
    { "id": "decision", "name": "Decision", "requirements": ["approval"], "entersWhen": "reviewed", "completesAt": "approved" }
  ],
  "milestones": [
    { "id": "reviewed", "name": "Reviewed", "requires": ["documents", "budget", "legal"] },
    { "id": "approved", "name": "Approved", "requires": ["approval"], "final": "approved" }
  ]
}
```

Removing `legal` from `reviewed` yields: "A case can reach 'Approved' without 'Legal review', which is marked as mandatory."

## Verification

Runs on `check-process` and `save-process-version`; blocking findings prevent saving. Only `message` is shown. The dependency graph has edges Requirement → Requirement and Requirement → Milestone from `dependsOn`, Milestone → Requirement from `requires`, and Requirement → entry Milestone for Stage members; any cycle is blocking.

| Code | Level | Condition | Message |
|---|---|---|---|
| `dependency-cycle` | blocking | a cycle in the graph above | "'{a}' and '{b}' each wait for the other." |
| `unknown-reference` | blocking | a named Requirement, Milestone, Stage, table, Role, Form, Policy, Attribute, Party, Member, or document type does not exist | "'{item}' refers to '{name}', which does not exist." |
| `unsatisfiable` | blocking | `atLeast` exceeds the designated count (checkable for `members`); `all` without `members`; `eachOffice` without `offices` or a collect table; empty assignment | "'{requirement}' can never be satisfied: {reason}." |
| `mandatory-bypass` | blocking | a final `approved` Milestone does not require a `mandatory` or `strict` Requirement, directly or through its listed Requirements' dependencies | "A case can reach '{milestone}' without '{requirement}', which is marked as {enforcement}." |
| `no-final` | blocking | no Milestone is final and no Outcome rejects | "No milestone or outcome ends the case." |
| `never-satisfies` | blocking | no Outcome has effect `satisfies` or `satisfies_with_condition` | "'{requirement}' has no outcome that satisfies it." |
| `non-human-judgement` | blocking | `agent` or `automation` on a review or approval | "'{requirement}' is {a kind}, so it must be decided by a person." |
| `duplicate-document-role` | blocking | two document entries on one Requirement share a role, or share a type with no role | "'{requirement}' asks for '{type}' twice without telling them apart." |
| `sod-self-reference` | blocking | `distinctFrom` names itself | "'{requirement}' cannot require a different decider from itself." |
| `sod-unordered` | warning | `distinctFrom` names a Requirement that may not be decided first | "'{requirement}' must be decided by someone other than the decider of '{other}', but '{other}' may not be decided first." |
| `sod-unverified` | ok | any `distinctFrom` | "Separation-of-duties rules are enforced when each decision is made. Whether enough eligible people exist is not checked." |
| `unreachable-milestone` | warning | a Milestone requires a Requirement that never applies | "'{milestone}' requires '{requirement}', which never applies." |
| `milestone-requires-discretionary` | warning | a Milestone requires a discretionary Requirement | "'{milestone}' requires '{requirement}', which is only added when needed." |
| `return-empty` | warning | a `returns` Outcome resolves to no Requirement | "'{requirement}' has a return outcome that returns nothing." |
| `return-self` | blocking | a `returns` Outcome names its own Requirement | "'{requirement}' cannot return itself." |
| `stage-membership` | blocking | a Requirement in two Stages | "'{requirement}' is in more than one stage." |
| `test-type-mismatch` | blocking | a test literal's type differs from the Attribute's, or an ordered comparison on text or yes/no | "'{item}' compares '{attribute}' with a {type}, which it is not." |
| `rule-overlap`, `rule-conflict`, `rule-unreachable`, `rule-gap` | 2 | table rules that can both match under `unique`; match with different results under `any`; are unreachable under `first`; leave declared inputs uncovered with no `otherwise` | "In '{table}', rules {i} and {j} can both apply to the same case." and kin |
| `mandatory-holds` | ok | enforcement verified | "Every approved case passes '{requirement}'." |
| `applicability-explained` | ok | any `appliesWhen` | "'{requirement}' applies when {sentence}, under {policies}." |

Each message has a fixture asserting the banned-word check.

## Versioning

Saving creates version `n+1` and moves the current pointer; new Cases start on it. In-flight Cases are unaffected until `migrate-case`, which previews and applies the difference: Requirements added or removed (over the Case's definition-origin Requirements; command-removed ids are reported, not re-added), enforcement changes, and Milestone, Stage, and applicability changes, whose effect on reached Milestones the preview names. Requirement ids are stable across versions so Decisions carry forward. A Requirement whose satisfaction rule tightened (`any` to `atLeast`, a larger `atLeast`, either to `all`, or a larger document or evidence minimum), whose document or evidence requirements grew, or whose applicability changed is recorded as migrated, and the impact policy applies to its Decisions as for a fact change. Decisions on a removed Requirement are superseded. The preview names Milestones the migration would reach or lose and whether it would end the Case.
