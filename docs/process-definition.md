# Process definition

The versioned template a Case runs under: which Requirements can apply, how each is satisfied and by whom, how they group into Stages and enable Milestones, and what changes to Evidence and facts do to prior Decisions. How a live Case is evaluated and changed under a definition is in [Case model](case-model.md). The rule model is informed by DMN 1.5 decision tables and simple unary tests, the plan model by CMMN 1.1 stages, sentries, and discretionary items, and the enforcement levels by the Business Motivation Model; none of those notations is exposed.

## Schema

A Process version's `definition` holds one `ProcessDefinition`. References to Roles, Forms, Policies, Attributes, Parties, document types, and Members are by slug, name, or email, so a definition is portable and templates create what they name.

```ts
type ProcessDefinition = {
  schemaVersion: 2;
  name: string;
  description?: string;
  intake: string;                          // Form slug that starts a Case
  requirements: Requirement[];
  stages?: Stage[];
  milestones: Milestone[];
  tables?: RuleTable[];                    // shared rules, referenced by id
  impact?: ImpactPolicy;
};

type Requirement = {
  id: string;                              // stable across versions
  name: string;
  kind: "review" | "approval" | "submission" | "acknowledgement";
  description?: string;                    // shown as part of "why this is required"
  appliesWhen?: Applicability;             // absent = always applies
  dependsOn?: string[];                    // Requirement or Milestone ids; all must hold
  satisfiedBy: Satisfaction;
  assignment: AssignmentPolicy;
  requires?: {
    documents?: { type: string; min?: number; role?: string }[];   // type slug; role unique per Requirement; min default 1
    forms?: string[];                                              // a Form response bound toward the Requirement
    evidence?: { min: number };                                    // Evidence of any kind, typed items included
  };
  cites?: string[];                        // Policy slugs; versions in force at decision time are recorded
  distinctFrom?: string[];                 // decider must differ from these Requirements' deciders
  enforcement?: "strict" | "mandatory" | "standard" | "guideline";   // default "standard"
  discretionary?: boolean;                 // defined but not in the initial set; added by command
  plannableBy?: string[];                  // Roles that may add a discretionary Requirement; `route` always may
  outcomes?: Outcome[];                    // default: Approve (satisfies), Return (returns)
  deadlineHours?: number;                  // of dischargeable time
  requireSignIn?: boolean;
};

type Satisfaction =
  | { any: true }                          // one satisfying Decision from any eligible Actor
  | { all: true }                          // one from every designated Member; `members` policy only
  | { atLeast: number }                    // n distinct satisfying Decisions
  | { eachOffice: true };                  // one per office; `offices` policy only

type AssignmentPolicy =
  | { role: string }                       // any Member holding the Role in the Project
  | { members: string[] }                  // designated Members, by email
  | { offices: string[]; role?: string }   // Party slugs of kind organization; a representative of each
  | { partyAttribute: string }             // the Party named by this Attribute on the Record
  | { table: string; role?: string }       // a RuleTable whose result names an office, or offices under `collect`
  | { agent: string } | { automation: string };   // submission and acknowledgement only

type Outcome = {
  name: string;
  effect: "satisfies" | "satisfies_with_condition" | "returns" | "vetoes" | "rejects";
  returns?: string[];                      // for `returns`: Requirements reopened; default this one's dependencies
};

type ConditionSpec = {                     // created by a `satisfies_with_condition` Decision
  text: string;
  owner: AssignmentPolicy;                 // who must meet it
  requires?: { evidence?: { min: number } };
  verifier: AssignmentPolicy;              // who confirms it is met
  blocks: { milestone: string } | { closure: true };
};

type Stage = {
  id: string;
  name: string;
  requirements: string[];                  // each Requirement in at most one Stage
  entersWhen?: string;                     // Milestone id; absent = entered at start
  completesAt: string;                     // Milestone id
  withdrawOnComplete?: boolean;            // default false
};

type Milestone = {
  id: string;
  name: string;
  requires: string[];                      // Requirement ids
  final?: "approved" | "closed";           // reaching a final Milestone ends the Case
};

type ImpactPolicy = {
  onEvidenceRevision?: "reconfirm" | "keep";      // default "reconfirm"
  onFactChange?: "reconfirm" | "keep";            // default "reconfirm"
  onDependencyReopen?: "reconfirm" | "keep";      // default "reconfirm"
  perRequirement?: { [requirementId: string]: Partial<ImpactPolicy> };
};

// Applicability and rule tables

type Applicability =
  | { all: Test[] }                        // every test holds
  | { any: Applicability[] }               // at least one holds
  | { not: Applicability }
  | { table: string; is: UnaryTests };     // a RuleTable's result satisfies the tests

type Test = { attribute: string; is: UnaryTests };

type UnaryTests = "-" | UnaryTest[] | { not: UnaryTest[] };   // "-" any value; a list: at least one
type UnaryTest =
  | Literal                                                   // equals; null = not set
  | { op: "<" | "<=" | ">" | ">="; value: Literal }
  | { from: Literal; to: Literal; open?: ("from" | "to")[] }; // interval, closed unless listed
type Literal = number | string | boolean | null | { date: string };

type RuleTable = {
  id: string;
  name: string;
  inputs: { attribute: string; values?: UnaryTest[] }[];      // values: the expected domain, for gap checking
  output: { name: string; values?: Literal[]; otherwise?: Literal };
  hit?: "unique" | "any" | "first" | "collect";              // default unique
  rules: { when: UnaryTests[]; then: Literal; reason?: string }[];   // when[i] tests inputs[i]
  cites?: string[];                                          // Policy slugs the table implements
};
```

## Meaning

**Requirements.** A Requirement is an obligation, not a task. Legal clearance is one Requirement whether five people or one are eligible to discharge it; replacing an eligible person neither creates nor erases it. A Requirement is practicable: a person who understands it can look at the Case and say whether it is satisfied. Where it cites Policies, it is the author's interpretation of them; the engine enforces the Requirement, never the Policy.

**Applicability** is evaluated from current facts. A Requirement that stops applying is withdrawn and its Decisions stay recorded; one that applies again returns to open, and its unsuperseded Decisions count subject to the impact policy. Tests compare a fact with a literal of the same type; text and yes/no support equality only; a fact that is not set satisfies only `null`.

**Rule tables** hold shared logic such as purchasing tiers or routing by classification. A rule matches when every `when` entry is satisfied. Under `unique` at most one rule may match; under `any` matching rules must agree; under `first` row order decides; under `collect` every matching result is returned. `otherwise` is the result when no rule matches. Each rule's `reason` is shown when explaining why a Requirement applies or who is asked.

**Dependencies** are the only sequencing. An entry may name a Requirement (satisfied or waived) or a Milestone (reached). All entries must hold.

**Satisfaction** is counted over unsuperseded satisfying Decisions by distinct Actors. `all` is valid only with a `members` policy and `eachOffice` only with an `offices` policy. Once satisfied, a Requirement stays satisfied under further satisfying Decisions; later Decisions are recorded, and their other effects apply.

**Outcomes** have explicit effects. `satisfies` counts toward satisfaction. `satisfies_with_condition` counts and creates a Condition from a `ConditionSpec` the decider supplies. `returns` reopens the named Requirements and supersedes their Decisions; the returning Requirement stays open. `vetoes` blocks every Milestone that requires the Requirement, regardless of how many satisfying Decisions exist, until `override` or `reopen` supersedes it. `rejects` ends the Case as rejected.

**Conditions** are Requirements created by a Decision: an owner who must meet it, an evidence requirement, a verifier who confirms it, and what it blocks, either one Milestone or final closure. "Concur provided X", "X has been verified", and "the case may close" are three records.

**Enforcement** follows the Business Motivation Model's levels. `strict`: cannot be removed or waived; only a satisfying Decision discharges it. `mandatory`: cannot be removed; waivable under `waive` authority with a reason. `standard`: removable under `route`, waivable under `waive`. `guideline`: shown, tracked, and flagged when overdue; never blocks a Milestone.

**Stages** group Requirements to answer "where is this case". A Stage is entered when `entersWhen` is reached and complete when `completesAt` is reached; both are derived on every evaluation, so a Stage is active again if its completing Milestone is un-reached. Every Requirement in a Stage depends on the entry Milestone. Completing a Stage leaves its open Requirements open: an obligation survives its grouping. With `withdrawOnComplete`, open `standard` and `guideline` Requirements in the Stage are withdrawn when the completing Milestone is reached; their Decisions stay recorded.

**Milestones** are derived: reached when every listed Requirement is satisfied, waived, or not applicable and no open Condition blocks it. A later reopen, return, veto, or reconfirmation need un-reaches it; history keeps when it was first reached and when it was lost. Reaching a final Milestone ends the Case.

**Discretionary** Requirements are defined but not in the initial set. `add-requirement` adds one under `route` authority or, when `plannableBy` names Roles, by a Member holding one. Requirements outside the definition need `route`.

**Requirements do not repeat.** One that must be met again is reopened by `returns`, `reopen`, or the impact policy; it keeps its identity and its earlier Decisions are superseded, never discarded.

**Deadlines** are measured in dischargeable time: the clock starts when the Requirement first becomes open, pauses while it is blocked or needs reconfirmation, resumes without reset, and is reset only by `reopen`. Overdue is flagged and emitted, never enforced.

**Requires** is checked at decision time against Evidence bound toward the Requirement: ready Document Versions by type, Form responses by Form, or any Evidence. Missing or superseded items are reported by type and role.

**Cites** records the Policy versions in force at the decision. The decider does not supply them.

## Example: contract clearance

```json
{
  "schemaVersion": 2,
  "name": "Contract clearance",
  "intake": "clearance-request",
  "tables": [
    { "id": "review-tier", "name": "Review tier",
      "inputs": [{ "attribute": "amount" }],
      "output": { "name": "tier", "values": ["standard", "elevated"], "otherwise": "standard" },
      "rules": [{ "when": [[{ "op": ">=", "value": 250000 }]], "then": "elevated", "reason": "Contracts at or above the simplified acquisition threshold" }],
      "cites": ["procurement-policy"] }
  ],
  "requirements": [
    { "id": "legal", "name": "Legal clearance", "kind": "review", "enforcement": "mandatory",
      "satisfiedBy": { "any": true }, "assignment": { "role": "Legal" },
      "cites": ["procurement-policy"], "deadlineHours": 72 },
    { "id": "security", "name": "Security clearance", "kind": "review",
      "appliesWhen": { "all": [{ "attribute": "handles_cui", "is": [true] }] },
      "satisfiedBy": { "any": true }, "assignment": { "role": "Security" } },
    { "id": "technical", "name": "Technical review", "kind": "review",
      "appliesWhen": { "table": "review-tier", "is": ["elevated"] },
      "satisfiedBy": { "atLeast": 2 },
      "assignment": { "members": ["a@example.gov", "b@example.gov", "c@example.gov"] } },
    { "id": "documents", "name": "Required documents accepted", "kind": "submission",
      "satisfiedBy": { "any": true }, "assignment": { "role": "Contracts" },
      "requires": { "documents": [{ "type": "justification" }, { "type": "budget", "role": "budget attachment" }] } },
    { "id": "final", "name": "Final approval", "kind": "approval",
      "dependsOn": ["ready"],
      "satisfiedBy": { "any": true }, "assignment": { "role": "Approver" },
      "distinctFrom": ["documents"], "cites": ["delegation-of-authority"],
      "outcomes": [
        { "name": "Approve", "effect": "satisfies" },
        { "name": "Approve with conditions", "effect": "satisfies_with_condition" },
        { "name": "Return", "effect": "returns", "returns": ["documents"] },
        { "name": "Reject", "effect": "rejects" }
      ] }
  ],
  "stages": [
    { "id": "review", "name": "Review", "requirements": ["legal", "security", "technical", "documents"], "completesAt": "ready" },
    { "id": "decision", "name": "Decision", "requirements": ["final"], "entersWhen": "ready", "completesAt": "cleared" }
  ],
  "milestones": [
    { "id": "ready", "name": "Ready for final approval", "requires": ["legal", "security", "technical", "documents"] },
    { "id": "cleared", "name": "Cleared", "requires": ["final"], "final": "approved" }
  ]
}
```

If the author removes `legal` from the `ready` Milestone, verification reports: "A case can reach 'Cleared' without 'Legal clearance', which is marked as mandatory." That is the first fixture in the engine test suite.

## Verification

Runs on `check-process` and `save-process-version`; blocking findings prevent saving. Only `message` is shown.

| Code | Level | Condition | Message |
|---|---|---|---|
| `dependency-cycle` | blocking | `dependsOn` or Stage entry forms a cycle | "'{a}' and '{b}' each wait for the other." |
| `unknown-reference` | blocking | a named Requirement, Milestone, Stage, table, Role, Form, Policy, Attribute, Party, Member, or document type does not exist | "'{item}' refers to '{name}', which does not exist." |
| `unsatisfiable` | blocking | `atLeast` exceeds the designated count; `all` without `members`; `eachOffice` without `offices`; empty assignment | "'{requirement}' can never be satisfied: {reason}." |
| `mandatory-bypass` | blocking | a final `approved` Milestone does not require a `strict` or `mandatory` Requirement, directly or through its listed Requirements' dependencies | "A case can reach '{milestone}' without '{requirement}', which is marked as {enforcement}." |
| `guideline-blocks` | blocking | a Milestone requires a `guideline` Requirement | "'{milestone}' requires '{requirement}', which is only a guideline." |
| `no-final` | blocking | no Milestone is final and no Outcome rejects | "No milestone or outcome ends the case." |
| `never-satisfies` | blocking | no Outcome has effect `satisfies` or `satisfies_with_condition` | "'{requirement}' has no outcome that satisfies it." |
| `non-human-judgement` | blocking | `agent` or `automation` on a review or approval | "'{requirement}' is a {kind}, so it must be decided by a person." |
| `sod-self-reference` | blocking | `distinctFrom` names itself | "'{requirement}' cannot require a different decider from itself." |
| `sod-unordered` | warning | `distinctFrom` names a Requirement that may not be decided first | "'{requirement}' must be decided by someone other than the decider of '{other}', but '{other}' may not be decided first." |
| `sod-unverified` | ok | any `distinctFrom` | "Separation-of-duties rules are enforced when each decision is made. Whether enough eligible people exist is not checked." |
| `duplicate-document-role` | blocking | two document entries on one Requirement share a role, or two share a type with no role | "'{requirement}' asks for '{type}' twice without telling them apart." |
| `unreachable-milestone` | warning | a Milestone requires a Requirement that never applies | "'{milestone}' requires '{requirement}', which never applies." |
| `stage-entry-cycle` | blocking | a Stage's entry Milestone requires a Requirement inside the Stage | "'{stage}' cannot be entered: '{milestone}' waits for a Requirement inside it." |
| `stage-membership` | blocking | a Requirement in two Stages | "'{requirement}' is in more than one stage." |
| `stage-withdraws-mandatory` | blocking | `withdrawOnComplete` on a Stage holding a `strict` or `mandatory` Requirement | "Completing '{stage}' would withdraw '{requirement}', which is marked as {enforcement}." |
| `rule-overlap` | blocking | `unique`: two rules can match the same facts | "In '{table}', rules {i} and {j} can both apply to the same case." |
| `rule-conflict` | blocking | `any`: overlapping rules with different results | "In '{table}', rules {i} and {j} can both apply but give different results." |
| `rule-unreachable` | warning | `first`: a rule wholly covered by earlier rules | "In '{table}', rule {i} can never be used; rule {j} always comes first." |
| `rule-gap` | warning; blocking when the table drives assignment | no `otherwise` and the declared input values leave a combination uncovered | "'{table}' gives no result when {attribute} is {range}." |
| `test-type-mismatch` | blocking | a test literal's type differs from the Attribute's, or an ordered comparison on text or yes/no | "'{item}' compares '{attribute}' with a {type}, which it is not." |
| `mandatory-holds` | ok | enforcement verified | "Every approved case passes '{requirement}'." |
| `applicability-explained` | ok | any `appliesWhen` | "'{requirement}' applies when {sentence}, under {policies}." |

Each message has a fixture asserting the banned-word check.

## Versioning

Saving creates version `n+1` and moves the current pointer; new Cases start on it. In-flight Cases are unaffected until `migrate`, which computes the difference between the two versions' Requirement sets over the Case's definition-origin Requirements, previews the consequences, and applies it as add and remove commands recorded in history. Requirements the Case removed by command are reported, not re-added; added and Condition Requirements are untouched. Ids are stable across versions so Decisions carry forward; a Requirement whose satisfaction rule tightened shows as needing reconfirmation.
