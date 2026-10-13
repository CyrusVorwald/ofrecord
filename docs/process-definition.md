# Process definition

The versioned template a Case runs under: which Requirements can apply, how each is satisfied and by whom, how they group into Stages and enable Milestones, and what changes to Evidence and facts do to prior Decisions. How a live Case is evaluated and changed is in [Case model](case-model.md).

## Schema

A Process version's `definition` holds one `ProcessDefinition`. References to Roles, Forms, Policies, Attributes, Parties, document types, and Members are by slug, name, or email, so a definition is portable and templates create what they name. Fields marked `// 2` or `// 3` belong to that phase, and the validator refuses each until it is built. Fields marked `// A` belong to the assisted submission slice, which follows Phase 1; they are accepted and verified ([Assisted submission](assisted-submission.md), Verification).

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
  forms?: { form: string; checks: Check[] }[];                  // A: Checks on a Form this Process asks for, by slug
  documentTypes?: { type: string; checks: Check[] }[];          // A: Checks on a document type a Requirement asks for
  returnAsks?: { setting: "advise" | "require" };               // A: absent = a Return names no asks
  envelope?: EnvelopeEntry[];              // 3 (ADR 0017, section 11): what an Agent may do by itself; absent = nothing
};

type Requirement = {
  id: string;                              // unique among the requirements; stable across versions
  name: string;
  kind: "review" | "approval" | "submission" | "acknowledgement";
  description?: string;                    // shown as part of "why this is required"
  appliesWhen?: Applicability;             // absent = always applies
  dependsOn?: string[];                    // Requirement ids (satisfied or waived) or Milestone ids (reached); all must hold; an id naming both means the Requirement
  satisfiedBy: Satisfaction;
  satisfiedWhen?: FixedRule;               // 2 (ADR 0002, section 7): satisfies it with no one deciding; `satisfiedBy` any only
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
                                           // for acknowledgement (all satisfies); plus Return (returns) for every kind but acknowledgement, when there is something to return to
  reassignableByAssignee?: boolean;        // default true for submission and acknowledgement, false otherwise
  deadlineHours?: number;                  // from the moment the Requirement first opens
  deadlineFrom?: { fact: string; months?: number; days?: number; monthEnd?: boolean };   // 2: counted from a date Attribute; months at most 1,200, days at most 36,600
  escalation?: { afterHours: number; to: AssignmentPolicy };   // 2: an additional Assignment; never a state change
  requireSignIn?: boolean;                 // a profile default of true is a floor
  checks?: Check[];                        // A
};

type Check = {                             // A: a typed question a model answers; see Assisted submission
  id: string;                              // unique in the definition; stable across versions
  name: string;
  question: string;                        // never built from submitted content
  answer: CheckAnswer;
  reads: CheckInput[];                     // at least one; nothing else reaches the model
  setting: "advise" | "require" | "decide";   // `decide`: Checks on submission and acknowledgement Requirements only
  threshold?: number;                      // 0 to 1; default 0.8; required for `decide`
  advice?: string;                         // shown to the requester on a concern
  sample?: number;                         // 0 to 1; the profile default is a floor
};

type CheckAnswer =
  | { type: "yes_no"; expect?: "yes" | "no" }                                        // default yes
  | { type: "choice"; choices: { id: string; label: string }[]; expect: string[] }
  | { type: "score"; min: number; max: number; expectAtLeast: number }
  | { type: "value"; of: "number" | "amount" | "date";                               // the model extracts; code compares
      compare: { op: "=" | "<" | "<=" | ">" | ">="; with: { field: string } | { fact: string }; within?: number } };

type CheckInput =
  | { field: string }                      // a Form field, by slug
  | { fact: string }                       // an Attribute, by slug
  | { document: string; role?: string }    // the text Rendition of the current Version of that type and role
  | { returnReason: true };                // the rationale of the Return that reopened the Requirement

type Satisfaction =
  | { any: true }                          // one satisfying Decision from any eligible Actor
  | { all: true }                          // one from every designated Member; `members` policy only
  | { atLeast: number }                    // n satisfying Decisions by distinct deciders
  | { eachOffice: true };                  // 2: one per office; `offices` or collect-table policy only

type FixedRule = {                         // 2: a deterministic rule a person wrote, saved with the Process version
  name: string;                            // named in the record and the verification report
  when: Applicability;                     // the same tests and rule tables as `appliesWhen`
  outcome?: string;                        // an Outcome whose effect is `satisfies`; default: the first in order
};

type AssignmentPolicy =
  | { role: string }                       // any Member holding the Role in the Project who can read the Case:
                                           // by `project.cases.read_all` there, or by having started it
  | { members: string[] }                  // designated Members, by email
  | { offices: string[]; role?: string }   // 2: Party slugs of kind organization
  | { partyAttribute: string }             // 2: the External Participants of the Party this `record_reference`
                                           // Attribute names; submission and acknowledgement only, `satisfiedBy`
                                           // any, never `requireSignIn`
  | { table: string; role?: string }       // 2: a RuleTable naming an office, or offices under `collect`
  | { app: string }                       // 2 (ADR 0018, section 1): an installed App by slug; submission and acknowledgement only
  | { agent: string }                      // 3 (ADR 0017, section 10): an Agent by slug, on any kind; acts by itself
                                           // only as the Envelope and a permission rule allow, and drafts otherwise
  | { automation: string };                // 3: submission and acknowledgement only

type Outcome = {
  name: string;
  effect: "satisfies" | "returns" | "rejects" | "vetoes" | "satisfies_with_condition";   // last two are 2
  returns?: string[];                      // for `returns`: Requirements reopened; default: the Requirements in dependsOn plus
                                           // the Requirements each Milestone in dependsOn or the Stage's entry Milestone requires
  condition?: ConditionSpec;               // 2: for `satisfies_with_condition`, which carries one
};

type ConditionSpec = {                     // 2: created by a `satisfies_with_condition` Decision
  text: string;                            // the hint shown before work starts; the decider writes the Condition's own text
  owner: AssignmentPolicy;                 // must provide the evidence
  requires?: { evidence?: { min: number } };
  verifier: AssignmentPolicy;              // confirms it is met
  blocks: { milestone: string } | { closure: true };
};

type Stage = {
  id: string;                              // unique among the stages
  name: string;
  requirements: string[];                  // each Requirement in at most one Stage
  entersWhen?: string;                     // Milestone id; absent = entered at start
  completesAt: string;                     // Milestone id
};

type Milestone = {
  id: string;                              // unique among the milestones
  name: string;
  requires: string[];                      // Requirement ids
  final?: "approved" | "closed";           // a command that makes it reached, when it was not, ends the Case
};

type ImpactPolicy = {
  onEvidenceSuperseded?: "reconfirm" | "keep";    // default reconfirm
  onFactChange?: "reconfirm" | "keep";            // default reconfirm
  onDependencyReopen?: "reconfirm" | "keep";      // default reconfirm
  perRequirement?: { [requirementId: string]: Partial<ImpactPolicy> };
};

type EnvelopeEntry = {                     // 3: what an Agent may do by itself on one Requirement
  requirement: string;                     // Requirement id
  operations: string[];                    // registry names whose `agent` field is `envelope`, such as `decide`
  outcomes?: string[];                     // Outcome names it may choose by `decide` or `reconfirm`; required with either
  when?: Applicability;                    // the same tests and rule tables as `appliesWhen`; absent = always
  afterOutsideText?: boolean;              // a Run that read outside text may still act here, under a permission
                                           // rule a second person confirmed (ADR 0017, section 8)
};

type Applicability =
  | { all: (Test | Applicability)[] }      // an Applicability among them is 2
  | { any: Applicability[] }               // 2
  | { not: Applicability }                 // 2
  | { table: string; is: UnaryTests };     // 2

type Test = { attribute: string; is: UnaryTests };
type UnaryTests = "-" | UnaryTest[] | { not: UnaryTest[] };   // "-" any value; a list: at least one
type UnaryTest =
  | Literal                                                   // equals; null = not set
  | { op: "<" | "<=" | ">" | ">="; value: Bound }
  | { from: Bound; to: Bound; open?: ("from" | "to")[] };     // 2: an end `open` names is left out
type Literal = number | string | boolean | null | { date: string };   // date is 2: a day, YYYY-MM-DD
type Bound = number | { date: string };                     // date is 2

type RuleTable = {                         // 2
  id: string;
  name: string;
  inputs: { attribute: string; values?: UnaryTest[] }[];
  output: { name: string; values?: Literal[]; otherwise?: Literal };
  hit?: "unique" | "any" | "first" | "collect";              // default unique
  rules: { when: UnaryTests[]; result: Literal; reason?: string }[];   // one `when` entry per input, in order
  cites?: string[];
};
```

## Meaning

Defaults are applied when a definition is verified or evaluated; the saved definition is exactly what the author wrote.

**Requirements.** An obligation, not a task; who is asked is the assignment policy. A Requirement is practicable: a person who understands it can look at the Case and say whether it is satisfied. Where it cites Policies, it is the author's interpretation of them; the engine enforces the Requirement, never the Policy. `requires.forms` (Phase 2) names Forms whose response must be added toward the Requirement, as `requires.documents` names document types: until a current response of each is added, it says "The Vendor questionnaire form response is missing."

**Applicability** is evaluated from current facts. A Requirement that stops applying is withdrawn; one that applies again returns to open, and its unsuperseded Decisions count subject to the impact policy. Tests compare a fact with a literal of the same type; text and yes/no support equality only; a fact that is not set satisfies only `null`. A `{ date }` literal (Phase 2) compares with a date fact by day, and with a timestamp fact by its day in UTC. Ordered comparisons apply to numbers and, from Phase 2, dates; ranges (Phase 2) to both. A range holds between its bounds, each included unless `open` names it; one that starts after it ends is refused. `all` holds when every part holds, and from Phase 2 a part may itself be composed; `any` (Phase 2) holds when one of its parts holds, `not` when its part does not, and `{ table, is }` when the table's result passes the tests. A test of a table that gives no result has no answer, and so has `not` of it, an `any` that no other part makes hold, and an `all` that no other part makes fail; a Requirement whose applicability has no answer does not apply.

**Rule tables** (Phase 2) hold shared logic. A rule matches when every `when` entry is satisfied by its input, as a test is, but `-`, which matches whatever its input holds, set or not, as in DMN; `otherwise` answers when none does, and without it the result is not set. Under `unique` one rule at most matches; under `any` the matching rules must agree; under `first` the first that matches in order gives the result; under `collect` the result is every matching rule's that is set, which a test passes when one of them does. Each rule's `reason` appears in "why this is required", which names the Policies the table cites with the Requirement's. A table whose hit policy its matching rules break, two rules under `unique` or different results under `any`, gives no result, as DMN gives null. The rule checks refuse at save a table whose matching rules could break its hit policy (two rules that can both match under `unique`, rules that can match with different results under `any`), so at run time a table without a result is one no rule matched and `otherwise` does not cover; such a Requirement does not apply, as one whose fact is not yet set does not.

**Satisfaction** counts unsuperseded satisfying Decisions by distinct deciders, where the decider is the Actor acted for when acting on behalf, and a person counts once, as the delegate or as the Actor acted for. Agents that share a Sponsor or a pinned model count as one decider (3; [ADR 0017](adr/0017-people-and-agents-decide.md), section 12), since their errors are not independent. Under `all`, "every designated Member" is the current designation: only the deciders now eligible count, and the designated Members a separation-of-duties rule bars are not counted, so no one is asked who would be refused. Once satisfied, a Requirement stays satisfied under further satisfying Decisions; later Decisions are recorded and their other effects apply.

**Outcomes.** `satisfies` counts toward satisfaction. `returns` reopens the named Requirements and supersedes their Decisions; the returning Requirement stays open. `rejects` ends the Case as rejected. `vetoes` (Phase 2) blocks every Milestone requiring the Requirement, however many satisfying Decisions exist, until an override or reopen supersedes it; a vetoed Requirement takes no further Decision until then. A Return never supersedes a veto: one naming a vetoed Requirement is refused (`vetoed`), and only `override-veto` and `reopen-requirement` supersede it. A later satisfying Decision by the vetoer does not lift the veto. After an override, the Requirement stands by its other unsuperseded Decisions: satisfied if they meet its rule, otherwise open. `satisfies_with_condition` (Phase 2) counts and creates a Condition.

**Conditions** (Phase 2). An Outcome with effect `satisfies_with_condition` carries a `condition`; the author sets its owner, verifier, and what it blocks. The decider writes the Condition's text, required as a reason is; the `text` the author gave the `condition` is the hint the Assignment shows before work starts ([Product principles](product-principles.md), 3). A Condition is two `mandatory` Requirements of origin `condition`, `<requirement>-condition-<n>-provide` and `-verify`: the owner's submission and the verifier's acknowledgement, which depends on the owner's submission, is decided by someone other than its submitter, and has the Outcomes Accept and Return, a Return sending the submission back to the owner. The owner's is named by the Condition's text and described by the hint, with the `requires` the author gave; the verifier's is named by the text and "(verification)". `n` counts the Conditions set on the Requirement, so no two share an id. Those ids are reserved: `duplicate-id` refuses a Requirement that takes one. A Condition is met once the verifier's Requirement is satisfied or waived. A Condition blocks its named Milestone, or under `closure` every final Milestone and `close-case`, and nothing else, through its verifier's Requirement; it is not an added Requirement. `rejects` is unaffected. A Condition still open is withdrawn when the Decision that created it is superseded, by whatever supersedes it, and while the Requirement it was set on does not apply, so it returns if that Requirement applies again: its two Requirements read withdrawn. One already met stays met. `migrate-case` is refused while an open Condition blocks a Milestone the new version lacks (`condition-blocks-missing`).

**Enforcement.** `mandatory`: cannot be removed; waivable under `waive` authority. `standard`: removable under `route`, waivable under `waive`. `strict` (Phase 2): neither removed nor waived. A Requirement is neither removed nor waived while its dependencies do not hold, so no mandatory Requirement is passed by. A vetoed Requirement is neither waived nor removed.

**Stages** answer "where is this case". A Stage is active from the moment its entry Milestone is reached until its completing Milestone is reached, both derived on every evaluation. Its entry Milestone is a dependency of every Requirement in it. Completing a Stage leaves its open Requirements open.

**Milestones** are reached when every listed Requirement is satisfied, waived, or not applicable and no open Condition blocks it. A later reopen, return, veto, or reconfirmation need un-reaches one; history records both instants.

**Requirements do not repeat.** One that must be met again is reopened by `returns`, `reopen-requirement`, or the impact policy; it keeps its identity and its earlier Decisions are superseded.

**Deadlines.** A Requirement opens when it first becomes present and applicable on the Case: at start, when added, when its applicability turns true, or by migration. A deadline from `deadlineHours` is counted from then and reset only by `reopen-requirement`; a Return does not reset it. A deadline counted from a fact (`deadlineFrom`, Phase 2) is the fact's date plus the months given, on the same day of the month, or the month's last day when it has fewer, and then the days given. With `monthEnd`, a fact on the last day of its month counts its months to the last day of the month they reach, as the Federal Audit Clearinghouse counts a single audit's nine months: 30 June plus 9 months is 31 March, and 31 May plus 9 months is 28 February, or 29 February in a leap year; a fact on any other day keeps its day, so 15 June plus 9 months is 15 March with or without it. It is chosen per deadline, since a clock counted from an ordinary date keeps the corresponding day. It falls due at the next midnight UTC after that day. It follows the fact: a change to the fact moves it, and a fact not set means no deadline yet. A Return does not move it, and `reopen-requirement` does not reset it, since it is not counted from the opening. A deadline that moves or is cleared is recorded on the entry that moved it, with the Requirement, the new deadline, and the old one, and the entry's sentence says so: "Budget review is now due on 30 September 2026, not 31 August 2026."; "Budget review no longer has a deadline." A deadline counted from the opening can move within a day, so it is named with its time: "Budget review is now due on 4 May 2026, 15:00 UTC, not 4 May 2026, 10:00 UTC." Overdue holds while the Requirement is open, blocked, or needs reconfirmation. It is flagged and emitted, never enforced. A deadline set or moved into the past is flagged at once, and a Requirement that becomes overdue by a command, a Return or a reconfirmation past its deadline included, is told so as if its deadline had just passed. Escalation (Phase 2) adds the people its policy names to those asked, `afterHours` after the deadline passes, while the Requirement is still to be worked. It changes no status and writes no history entry. It adds only people its Requirement does not already ask, so no one is asked twice. Those it adds are eligible, as any Assignment makes its assignee, and decide under separation of duties. It needs a deadline, and a reset deadline resets it. A Requirement satisfied by `all` cannot escalate, since it asks a decision of each person it names and no one an escalation adds could stand in for one.

**Returns.** A Return reopens the Requirements it names and supersedes their Decisions; the returning Requirement stays open but is blocked until each named Requirement is satisfied or waived again, or stops applying. A Return that names a waived Requirement lifts the waiver; one that names a Requirement that does not apply changes nothing.

**Discretionary Requirements** exist on a Case only once added by command. A Role its `plannableBy` (Phase 2) names may add one by its id, as a holder of `project.route` may; a Requirement written inline for one Case needs `project.route`. A Milestone that lists one counts it as not applicable until then. A Requirement added by command blocks every final Milestone and `close-case` until it is satisfied, waived, or withdrawn.

**Cites** records the Policy versions in force at the decision; the decider does not supply them.

**Checks** (A) are typed questions a model answers about what is submitted; their meaning, the three settings, and the asks of a Return are in [Assisted submission](assisted-submission.md). A Check never changes applicability or satisfaction. A Check set to `decide` may satisfy a submission or acknowledgement Requirement through the `decide` command, as its own Actor; on a review or approval it is refused.

**Fixed rules** (2; [ADR 0002](adr/0002-pure-engine-verification-on-save.md), sections 5 and 7). A Requirement's `satisfiedWhen` is a rule a person wrote that satisfies it with no one deciding, such as "Amount under 500 USD and Vendor on the approved list". Its `when` is evaluated as `appliesWhen` is, by pure tests, with no model. It is not a satisfaction kind, since `satisfiedBy` counts Decisions and the rule makes one, so it goes only with `satisfiedBy` any. The System records the Decision under the Case lock, as a command, in the transaction of any command after which evaluation finds the Requirement open and the rule's tests true, whether that command set the facts or opened the Requirement with them already true; that command's preview shows it, as it shows any consequence. It records the Outcome `outcome` names, or else the Requirement's first Outcome whose effect is `satisfies`; it never returns, rejects, vetoes, waives, overrides, or sets a Condition, since a Condition needs a person to write its text. Each fact its tests read must have come from a Form response bound to the Case as Evidence, and the Decision cites that Evidence; otherwise the rule does not apply and the people the assignment policy names are asked. Separation of duties treats the person who saved the Process version as the rule's decider, so it does not apply to a Case that person started or where `distinctFrom` bars them, and people are asked instead. A change to a fact it read supersedes its Decision and reopens the Requirement for people to decide, whatever the impact policy, since a rule's Decision holds no judgement to keep. The Decision names the rule, the Process version, and the person who saved it ([Case model](case-model.md)), and the Audit package prints the rule's text and the facts it read beside it. It needs no model and no permission rule, so it works in every profile, boundary installs included.

**Agents** (3; [ADR 0017](adr/0017-people-and-agents-decide.md), sections 4 and 10 to 12). An assignment policy may name an Agent on any Requirement kind, and the Case says it waits on the Agent by name. An Agent drafts for the people the Requirement asks, any one of whom may confirm its Draft; where the Agent alone is asked, the Draft goes to the Requirement's escalation, then the Agent's Sponsor, then the administrators, skipping anyone the engine would bar. It acts by itself only where two keys both allow it: the Envelope of the Case's Process version and a permission rule, the strictest effect winning. Either can refuse, and a refusal leaves a Draft. It never waives a Requirement or overrides a veto. Separation of duties binds the Agent, its Sponsor, and the setter of the permission rule it acts under as deciders: an Agent never decides a Case any of them started or where `distinctFrom` bars any of them. When a fact or an Evidence Version that an Agent's own Decision read changes, that Decision is superseded and the Requirement reopens for people, whatever the impact policy, as a fixed rule's does, since it holds no person's judgement to keep (ADR 0002, section 5).

**The Envelope** (3; [ADR 0017](adr/0017-people-and-agents-decide.md), section 11) is the part of a Process version that names what an Agent may do by itself. The Process author writes it, and it is verified on save. Each entry names a Requirement, the operations an Agent may act on there, the Outcomes it may choose by `decide` or `reconfirm`, and `when` tests, the same pure tests and rule tables as `appliesWhen`, so the engine evaluates it without a model. A Process version with no Envelope lets no Agent act by itself: this is the opt-in, per Process. The Envelope is one of two keys: an Agent still needs a permission rule, and nothing in the Envelope loosens the floor (ADR 0017, section 12). It names only operations the registry's `agent` field marks `envelope`: not one an Agent only drafts, such as removing a Requirement, reassigning, or saving a definition, and not one it never does (`envelope-operation`). In the first release it names only Outcomes whose effect is `satisfies` or `returns` (`envelope-outcome-held`); the rest stay Drafts under every layer, and so does a satisfying Decision that completes a Milestone delivered outside the Organization, which the service judges when the Agent acts (the `DECISIONS.md` entry **People and Agents decide under rules the record proves, owner decided 2026-10-13**). A Run that read outside text decides nothing by itself unless the entry sets `afterOutsideText`, and then only under a permission rule a second person confirmed; the record says it read outside text (ADR 0017, section 8).

**Reason** is required on `add-requirement`, `remove-requirement`, `waive-requirement`, `reopen-requirement`, `override-veto`, `close-case`, and `reopen-case`. Rationale on a Decision is optional for `satisfies` and `satisfies_with_condition`, whose Condition's text is required instead (`condition-required`: "Approve with conditions on Legal review needs a condition.") and refused on any other Outcome (`condition-unexpected`: "Approve on Legal review takes no condition."); it is required for `returns`, `rejects`, and `vetoes`. An Agent's own Decision always carries its reason, whatever its Outcome, since a Decision no person adopted cannot be proved without one (3; [ADR 0017](adr/0017-people-and-agents-decide.md), section 7).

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

Removing `legal` from `reviewed` yields: "A case can reach the Approved milestone without Legal review, which is marked as mandatory."

## Verification

Runs on `check-process` and `save-process-version`; blocking findings prevent saving. Only `message` is shown; `requirementIds`, `milestoneIds`, and `checkIds` (A) point a finding at its part. Both also render each requirement, stage, milestone, and rule table (2) in one sentence (`sentences`, by id), which a saved version keeps as rendered then: "Legal review: a review by anyone with the Legal role, after Quote and justification, when Amount is at least 25,000, under Procurement policy, mandatory." Composed applicability reads "when Amount is at least 25,000 or Vendor is new": a part joined otherwise than its parent is grouped, "both" or "either" before two items and "all of" or "one of" before more ("when both Amount is at least 25,000 and Vendor is new, or Urgent is yes"); `not` is said by negating each test inside it ("Amount is not at least 25,000"); a range is one phrase, an open end of days said as the closed day beside it ("from 2 May 2026 to 31 May 2026") and of numbers marked ("from 0 (not included) to 25,000"); and a table test is named by its table ("Vendor risk is high"). A rule table reads "Vendor risk: a rule table giving Risk from Amount and Vendor by the first rule that matches, or standard when none matches.", its hit policy named as "the one rule that matches", "the rules that match, which must agree", or "every rule that matches". A deadline from a fact reads "due 6 months after Audit accepted", and one with `monthEnd` "due 9 months after Fiscal year end, from month end to month end"; a Case's deadline sentence names the day it reaches and leaves that clause out. An escalation reads "escalated to anyone with the Finance lead role 36 hours after it is overdue", and in days when its hours are whole days: "escalated to anyone with the Finance director role 30 days after it is overdue". A Party's people read "a submission by the people invited for Subrecipient". The dependency graph has edges Requirement → Requirement and Requirement → Milestone from `dependsOn`, Milestone → Requirement from `requires`, and Requirement → entry Milestone for Stage members; any cycle is blocking.

The report names every Requirement a fixed rule may satisfy (2, `fixed-rule-satisfies`) and every Requirement the Envelope lets an Agent decide by itself (3, `agent-may-decide`), so the author sees before saving where no person need decide ([ADR 0002](adr/0002-pure-engine-verification-on-save.md), section 7; [ADR 0017](adr/0017-people-and-agents-decide.md), section 11).

| Code | Level | Condition | Message |
|---|---|---|---|
| `dependency-cycle` | blocking | a cycle in the graph above | "{a} and {b} each wait for the other."; for a cycle of one, "{a} waits for itself." |
| `unknown-reference` | blocking | a named Requirement, Milestone, Stage, table, Role, Form, Policy, Attribute, Party, Member, Agent (3), or document type does not exist, a deadline's fact, an escalation's Role or Members, a table's inputs and Policies, and a Condition's Milestone, owner, and verifier included (2), a fixed rule's Outcome and tests (2), and an Envelope entry's Requirement, Outcomes, and tests (3) | "{item} refers to {name}, which does not exist."; for a Stage's milestone to complete at, "The {stage} stage completes at a milestone that does not exist." |
| `unsatisfiable` | blocking | `atLeast` exceeds the designated count (checkable for `members`); `all` without `members`; empty assignment, or an escalation that names no one (2), "its escalation asks no one" | "{requirement} can never be satisfied: {reason}." |
| `mandatory-bypass` | blocking | a final `approved` Milestone does not require a `mandatory` or `strict` Requirement that is not discretionary, directly or through its listed Requirements' dependencies | "A case can reach the {milestone} milestone without {requirement}, which is marked as {enforcement}." |
| `no-final` | blocking | no Milestone is final and no Outcome rejects | "No milestone or outcome ends the case." |
| `never-satisfies` | blocking | no Outcome has effect `satisfies` or `satisfies_with_condition` | "{requirement} has no outcome that satisfies it." |
| `non-human-judgement` | 2, blocking | `app` (2) or `automation` (3) on a review or approval, once a policy names one (the schema refuses each until then); `agent` is allowed on every kind ([ADR 0017](adr/0017-people-and-agents-decide.md), section 10) | "{requirement} is {a kind}, so {name} cannot decide it.", where {name} is the App or the Automation |
| `fixed-rule-satisfaction` | 2, blocking | `satisfiedWhen` with `satisfiedBy` other than `any` | "{requirement} may be satisfied by the rule {rule}, so one decision must be enough to satisfy it." |
| `fixed-rule-outcome` | 2, blocking | `satisfiedWhen.outcome` names an Outcome whose effect is not `satisfies`, or the Requirement has none whose effect is | "The rule {rule} can only satisfy {requirement}, so it cannot record {outcome}."; with none, "{requirement} has no outcome the rule {rule} can record." |
| `envelope-operation` | 3, blocking | an Envelope entry names an operation the registry's `agent` field does not mark `envelope`: one an Agent only drafts or never does | "The envelope for {requirement} names {operation}, which an agent never does by itself." |
| `envelope-outcome-held` | 3, blocking | an Envelope entry names an Outcome whose effect is `rejects`, `vetoes`, or `satisfies_with_condition`, which stay Drafts in the first release | "The envelope for {requirement} names {outcome}, which an agent only drafts." |
| `envelope-no-outcome` | 3, blocking | an Envelope entry names `decide` or `reconfirm` and no Outcome | "The envelope for {requirement} lets an agent decide it but names no outcome." |
| `party-attribute-judgement` | 2, blocking | `partyAttribute` on a review or approval | "{requirement} is {a kind}, so it cannot ask the people invited for {attribute}." |
| `party-attribute-not-party` | 2, blocking | `partyAttribute` names an Attribute that is not a reference to a Party Record | "{requirement} asks the people invited for {attribute}, but {attribute} does not name a party." |
| `party-attribute-verifier` | 2, blocking | `partyAttribute` as a Condition's verifier | "{outcome} on {requirement} has the people invited for {attribute} verify its condition, which someone in the organization must do." |
| `party-attribute-satisfaction` | 2, blocking | `partyAttribute` with `satisfiedBy` other than `any` | "{requirement} asks the people invited for {attribute}, so one of them must be enough to satisfy it." |
| `party-attribute-sign-in` | 2, blocking | `partyAttribute` with `requireSignIn` | "{requirement} requires sign-in, which the people invited for {attribute} never do." |
| `party-attribute-held-check` | 2, blocking | `partyAttribute` with a Check at `require` or `decide` on the Requirement or a document type it asks for, since the participant's page shows no Check | "{requirement} asks the people invited for {attribute}, who see no checks, so {check} may only advise." |
| `party-attribute-escalation` | 2, blocking | `partyAttribute` in `escalation.to` | "{requirement} escalates to the people invited for {attribute}, but an escalation asks someone in the organization." |
| `condition-missing` | 2, blocking | an Outcome with effect `satisfies_with_condition` carries no `condition` | "{outcome} on {requirement} sets a condition but says nothing about it." |
| `condition-unused` | 2, warning | an Outcome of another effect carries a `condition` | "{outcome} on {requirement} carries a condition it never sets." |
| `duplicate-document-role` | blocking | two document entries on one Requirement share a role, or share a type with no role | "{requirement} asks for {role or type} twice without telling them apart." |
| `sod-self-reference` | blocking | `distinctFrom` names itself | "{requirement} cannot require a different decider from itself." |
| `sod-unordered` | warning | `distinctFrom` names a Requirement that may not be decided first | "{requirement} must be decided by someone other than the decider of {other}, but {other} may not be decided first." |
| `sod-unverified` | ok | any `distinctFrom` | "Separation of duties is enforced when each decision is made. Whether enough eligible people exist is not verified." |
| `unreachable-milestone` | warning | a Milestone requires a Requirement that never applies, judged by trying the values around the literals its tests and its tables name (2) | "The {milestone} milestone requires {requirement}, which never applies." |
| `milestone-requires-discretionary` | warning | a Milestone requires a discretionary Requirement | "The {milestone} milestone requires {requirement}, which is added only when needed." |
| `plannable-not-discretionary` | 2, warning | `plannableBy` on a Requirement that is not discretionary | "{requirement} names who may add it, but it is not added only when needed." |
| `return-empty` | warning | a `returns` Outcome resolves to no Requirement | "{requirement} has a return outcome that returns nothing." |
| `return-self` | blocking | a `returns` Outcome names its own Requirement | "{requirement} cannot return itself." |
| `stage-membership` | blocking | a Requirement in two Stages | "{requirement} is in more than one stage." |
| `duplicate-id` | blocking | two requirements, two stages, two milestones, two tables (2), or two Checks (A) share an id, or a requirement takes an id a Condition reserves (2); a requirement and a milestone may share one | "Two requirements share the id {id}.", and so for stages, milestones, tables, and checks; "{requirement} takes the id {id}, which conditions use." |
| `test-type-mismatch` | blocking | a test literal's type differs from the Attribute's, a `{ date }` literal included, which needs a date or timestamp (2), or an ordered comparison or a range (2) on text or yes/no; in a Requirement's tests, a fixed rule's (2), an Envelope entry's (3), or a table's rules (2); or a table test's literal is of no type the table's results and `otherwise` give (2) | "{item} compares {attribute} with {type}, which it is not.", where {item} is the Requirement, the fixed rule, the Envelope entry by its Requirement, or the table, {attribute} the Attribute or the table, and {type} is "text", "a number", "yes or no", or "a date" |
| `deadline-fact-type` | 2, blocking | `deadlineFrom.fact` names an Attribute that is not a `date`, or one that holds several values | "{requirement} counts its deadline from {attribute}, which is not a date."; for one that holds several values, "{requirement} counts its deadline from {attribute}, which holds several dates." |
| `deadline-twice` | 2, blocking | both `deadlineHours` and `deadlineFrom` | "{requirement} has two deadlines. Keep one." |
| `deadline-empty` | 2, blocking | `deadlineFrom` with neither months nor days above 0 | "{requirement} counts its deadline from {attribute} but adds no time to it." |
| `escalation-without-deadline` | 2, blocking | `escalation` on a Requirement with no deadline | "{requirement} escalates after its deadline but has none." |
| `escalation-under-all` | 2, blocking | `escalation` on a Requirement satisfied by `all` | "{requirement} escalates, but asks everyone it names, so no one it adds can decide it." |
| `escalation-to-same` | 2, warning | `escalation.to` is the Requirement's own assignment policy | "{requirement} escalates to the people it already asks." |
| `rule-overlap` | 2, blocking | two rules of a `unique` table can both match | "In {table}, rules {i} and {j} can both apply to the same case." |
| `rule-conflict` | 2, blocking | two rules of an `any` table can both match and give different results | "In {table}, rules {i} and {j} can apply to the same case with different results." |
| `rule-unreachable` | 2, blocking | a rule of a `first` table that no case reaches, since the rules before it match every case it matches | "In {table}, rule {i} never applies, because earlier rules apply to every case it matches." |
| `rule-gap` | 2, warning | a table without `otherwise` leaves a combination of its inputs' values that no rule matches; a finding for each, the first ten | "In {table}, no rule applies when {combination}.", the combination said as applicability says it ("Amount is from 25,000 (not included) to 50,000 (not included) and Vendor is new"), and never a value the Attribute cannot hold |
| `mandatory-holds` | ok | enforcement verified | "Every approved case passes {requirement}." |
| `applicability-explained` | ok | any `appliesWhen` | "{requirement} applies when {sentence}, under {policies}." |
| `fixed-rule-satisfies` | 2, ok | any `satisfiedWhen` | "{requirement} may be satisfied by the rule {rule} when {sentence}, without a person deciding." |
| `agent-may-decide` | 3, ok | an Envelope entry that names Outcomes | "An agent may decide {requirement} by itself, choosing {outcomes}, when {sentence}, where a permission rule allows it."; with no `when`, its clause is left out, and with `afterOutsideText`, "even after reading text from outside the organization," follows "by itself," |

The rule checks (Phase 2) try one value from each stretch between the bounds a table's rules and declared values name, a whole number on a rating, none below 0 on a currency or a rating, which hold no such value, and not set, and lists of them for an input that holds several; they explore the table's inputs, not a Case's states, so ADR 0002 holds. `unreachable-milestone` tries the Attributes a Requirement's applicability reads, its tables' inputs included, the same way. Past 100,000 combinations a table is taken to have no unreachable rule and names the gaps found, and a Requirement is taken to apply. A `first` table is not checked for unreachable rules when an input that holds several is read twice or tested with `not` in two rules, since those lists then do not stand for every list. A table without `otherwise` is checked for gaps over its declared values, every number and date, yes and no, and each single value of an input that holds several; not set is no gap, and a table with any other input that declares no values is not checked. Neighbouring stretches with the same rules left are one gap; an input any value of which leaves the gap is left out of it; at most the first ten gaps are named.

Each message has a fixture asserting its sentence, and `writing.test.ts` checks every message against the glossary's writing rules. The Check findings (A) are listed in [Assisted submission, Verification](assisted-submission.md#verification); they need the ceiling in force, the adapter's description, each Check's setting in the current version, and its scored figures; the service passes them in with the other references, so verification stays pure.

## Versioning

Saving creates version `n+1` and moves the current pointer; new Cases start on it. A save that names the version it was edited from is refused (`process-changed`) when another was saved since, so two authors never overwrite each other unseen. What a version changes from the one before it is said a sentence each, parts matched by id ("Legal review added: a review by anyone with the Legal role.", "The Approved milestone now requires Legal review.", "Budget review is now due within 48 hours, not 72.", "Budget review is now due 9 months after Fiscal year end, not within 72 hours.", "Budget review is now escalated to anyone with the Finance lead role 2 days after it is overdue.", "Budget review no longer escalates.", "Vendor risk added: a rule table giving Risk from Amount and Vendor by the first rule that matches.", "The rules of Vendor risk changed.", "This adds the check Vendor named.", "Quote check moves from advise to require."): `check-process` says it for a draft against the version named as its base, and a save keeps it on the version, rendered against the version it replaced. In-flight Cases are unaffected until `migrate-case`, which previews and applies the difference: Requirements added or removed (over the Case's definition-origin Requirements; command-removed ids are reported, not re-added), enforcement changes, and Milestone, Stage, and applicability changes, whose effect on reached Milestones the preview names. Checks added, removed, or changed (A) are listed in the preview and change nothing already recorded. The Envelope (3) and each fixed rule (2) belong to the version, so an in-flight Case acts under its own version's until `migrate-case`, whose preview lists a change to either, as it lists Checks. Requirement ids are stable across versions so Decisions carry forward. A Requirement whose satisfaction rule tightened (`any` to `atLeast`, a larger `atLeast`, either to `all`, or a larger document or evidence minimum), whose document, Form, or evidence requirements grew, or whose applicability changed, a rule table it reads included, is recorded as migrated, and the impact policy applies to its Decisions as for a fact change. Decisions on a removed Requirement are superseded. The preview names Milestones the migration would reach or lose and whether it would end the Case.
