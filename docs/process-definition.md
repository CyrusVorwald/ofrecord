# Process definition

**Purpose.** The schema users author when they define a Process (Part A), how the engine executes and verifies it (Parts B and C, internal), and how versions and migrations work (Part D). The engine package is written from this document (ADR 0002). Parts marked **internal** may use engine vocabulary; nothing in them is quoted on a user-facing surface.

## Part A: the user-facing schema

A Process version's `definition` column holds one `ProcessDefinition`. The Process editor, `draft-process`, `check-process`, and templates all produce and consume this shape. Types are given in TypeScript notation; the zod schema in code is authoritative for validation, and this document is authoritative for meaning.

```ts
type ProcessDefinition = {
  schemaVersion: 1;
  name: string;
  description?: string;
  /** Step ids that activate when a Case starts. Usually one intake Step. */
  start: StepId[];
  steps: Step[];
  /** Process-scoped Attributes (exist only while a Record is in this Process). */
  attributes?: AttributeRef[];
  /** What happens when a Decision is compensated (ADR 0003). */
  compensation?: { returnTo: StepId | "restart" };
};

type StepId = string;           // stable within the Process across versions; slug-like

type Step = {
  id: StepId;
  name: string;
  description?: string;
  kind: "intake" | "task" | "decision";
  /** No path may reach the `approved` final state without completing this Step. */
  mandatory?: boolean;
  /** How incoming connections combine. Default "any". */
  join?: "any" | "all";
  outcomes: Outcome[];
  rules: StepRules;
};

type Outcome = {
  name: string;                 // "Approve", "Return", "Reject", "Submit", "Acknowledge"
  /** Next Step(s), or a final state. An array activates every listed Step in parallel. */
  to: StepId | StepId[] | FinalState;
  /** Optional condition on Attributes; when present, this Outcome is chosen automatically
      by the engine after completion if the condition holds and the Step has `autoRoute`. */
  when?: Condition;
};

type FinalState = { final: "approved" | "rejected" | "closed" };

type StepRules = {
  /** Who may complete the Step. At least one entry required for task and decision Steps. */
  eligible: Eligibility[];
  /** What must be present before the Step can be completed. */
  requires?: {
    forms?: FormRef[];          // a Form response for each listed Form version
    evidence?: { min: number; kinds?: ("file" | "form_response")[] };
    policies?: PolicyRef[];     // Policy versions the completer must cite; all listed are recorded
  };
  /** Separation of duties. */
  distinctFrom?: StepId[];      // completer must differ from the completer(s) of these Steps
  minDistinctCompleters?: number; // this Step needs N completions by N different Actors
  /** Deadlines. */
  deadline?: { hours: number; from: "activation" | "case_start" };
  escalation?: { afterHours: number; to: Eligibility; repeat?: boolean };
  /** Whether an assignee may hand off to another eligible Actor. Default true for task, false for decision. */
  allowReassign?: boolean;
  /** Choose an Outcome automatically from `when` conditions. Only valid on task Steps. */
  autoRoute?: boolean;
};

type Eligibility =
  | { role: string }                                  // any Member holding this Role in the Project
  | { members: string[] }                             // specific Member actor ids
  | { partyAttribute: string }                        // the Party referenced by this Attribute on the Record
  | { externalParticipant: string }                   // a specific External Participant actor id
  | { agent: string }                                 // an Agent actor id; never valid on decision Steps
  | { automation: string };                           // an Automation actor id; never valid on decision Steps

type Condition =
  | { attribute: string; op: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "in" | "isSet" | "isNotSet"; value?: unknown }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

type FormRef = { formId: string; versionId?: string };     // omitted version = current at Case start
type PolicyRef = { policyId: string; versionId?: string }; // omitted version = version in force at completion
type AttributeRef = { attributeId: string };
```

### Meaning of each field

- **Step kinds.** `intake` is where a Case begins; it usually requires a Form and has one Outcome. `task` is work that produces no judgement: attach, acknowledge, fill a form. `decision` is a judgement between named Outcomes. Only `decision` Steps produce Decisions; only humans may complete them (see eligibility rules below).
- **Outcomes.** Every Step has at least one. A Step with exactly one Outcome is completed by "done"; a Step with several presents them as choices. `to` may name one Step, several Steps (all activate, in parallel), or a final state.
- **Join.** With `any`, the Step activates each time any incoming connection arrives, so a loop back re-activates it. With `all`, the Step activates once every incoming connection has arrived since the Step last completed.
- **Mandatory.** Verification proves no path reaches `approved` without this Step having completed. It says nothing about `rejected` or `closed`.
- **Eligibility.** Evaluated at Assignment creation (to compute who is asked) and again at completion (to check who actually did it). `partyAttribute` resolves the Attribute on the Case's Record to a Party Record, then to the External Participant or Member linked to that Party. `agent` and `automation` entries on a `decision` Step are a **blocking** verification finding.
- **Requires.** Checked at completion. Forms: a response to that Form exists on this Case for this activation. Evidence: at least `min` items attached to this activation. Policies: the completer's client passed citations for each listed Policy; the versions recorded are those in force at the completion instant unless pinned.
- **Separation of duties.** `distinctFrom` compares the completing Actor against every recorded completer of the named Steps on this Case, across all activations. `minDistinctCompleters` turns one Step into N Assignments to N different eligible Actors and fires once all N have completed with the same Outcome; a disagreement routes by the majority Outcome, or, if the definition sets `disagreement: "escalate"`, activates the escalation target. Both constraints apply to Agents and Automations exactly as to humans.
- **Deadline and escalation.** A deadline creates `due_at` on the Assignment. Escalation, when the deadline passes, creates an additional Assignment for the escalation target; the original stays open unless `repeat` is false and the escalation target completes first. Escalation is recorded in Case history.
- **Compensation.** When a Decision is compensated (ADR 0003), the Case returns to the named Step or restarts. Without this field, compensation is not available for the Process and mistakes are handled by a new Case.

### Worked example: purchase request

A purchase request routes to Legal and Budget in parallel for amounts over a threshold, joins, then goes to an approver who cannot be the requester. Legal review is mandatory.

```json
{
  "schemaVersion": 1,
  "name": "Purchase request",
  "start": ["intake"],
  "steps": [
    { "id": "intake", "name": "Submit request", "kind": "intake",
      "outcomes": [{ "name": "Submit", "to": "triage" }],
      "rules": { "eligible": [{ "role": "Requester" }], "requires": { "forms": [{ "formId": "purchase-request-form" }] } } },

    { "id": "triage", "name": "Route by amount", "kind": "task",
      "outcomes": [
        { "name": "Small purchase", "to": "manager_approval", "when": { "attribute": "amount", "op": "lt", "value": 10000 } },
        { "name": "Large purchase", "to": ["legal_review", "budget_review"], "when": { "attribute": "amount", "op": "gte", "value": 10000 } }
      ],
      "rules": { "eligible": [{ "automation": "router" }], "autoRoute": true } },

    { "id": "legal_review", "name": "Legal review", "kind": "decision", "mandatory": true,
      "outcomes": [
        { "name": "Clear", "to": "final_approval" },
        { "name": "Return to requester", "to": "intake" }
      ],
      "rules": { "eligible": [{ "role": "Legal" }],
                 "requires": { "policies": [{ "policyId": "procurement-policy" }] },
                 "deadline": { "hours": 72, "from": "activation" },
                 "escalation": { "afterHours": 96, "to": { "role": "General Counsel" } } } },

    { "id": "budget_review", "name": "Budget review", "kind": "decision",
      "outcomes": [
        { "name": "Funds available", "to": "final_approval" },
        { "name": "Return to requester", "to": "intake" }
      ],
      "rules": { "eligible": [{ "role": "Finance" }], "requires": { "evidence": { "min": 1 } } } },

    { "id": "final_approval", "name": "Final approval", "kind": "decision", "join": "all",
      "outcomes": [
        { "name": "Approve", "to": { "final": "approved" } },
        { "name": "Reject", "to": { "final": "rejected" } }
      ],
      "rules": { "eligible": [{ "role": "Approver" }], "distinctFrom": ["intake"],
                 "requires": { "policies": [{ "policyId": "delegation-of-authority" }] } } },

    { "id": "manager_approval", "name": "Manager approval", "kind": "decision",
      "outcomes": [
        { "name": "Approve", "to": { "final": "approved" } },
        { "name": "Reject", "to": { "final": "rejected" } }
      ],
      "rules": { "eligible": [{ "role": "Manager" }], "distinctFrom": ["intake"] } }
  ]
}
```

Verification of this definition reports one blocking finding: "A case can be approved without passing 'Legal review', which is marked as required, on the path Submit request → Route by amount → Manager approval → Approve." The author either removes `mandatory` from Legal review, marks Legal review as required only for large purchases (not expressible in version 1 of the schema; the finding stays), or routes small purchases through Legal as well. This is the acceptance test from the brief (section 7, first criterion) and is the first test in the engine suite.

Note also that the `all` join on Final approval has a subtlety: if Legal returns the Case to intake while Budget has already cleared, Budget's arrival at Final approval is still pending when the Case comes back around. Verification does not flag this (it is sound: the Case can complete), but the report includes an informational finding: "'Final approval' waits for both 'Legal review' and 'Budget review'. If one of them returns the case to an earlier Step, the other's result is kept."

## Part B: execution (internal)

> This part uses engine vocabulary. Nothing here is user-facing.

### Compilation to a workflow net

A `ProcessDefinition` compiles to a workflow net: a Petri net with one source place `i`, one sink place `o`, and every node on a path from `i` to `o`.

| Definition construct | Net construct |
|---|---|
| Case start | Source place `i`; a silent transition `t_start` consumes from `i` and produces into the input place of each Step in `start` |
| Step `s` with `join: any` | One input place `p_in(s)`; every incoming connection produces into it |
| Step `s` with `join: all` | One input place per incoming connection, `p_in(s, from)`; the Step's transitions consume one token from each |
| Outcome `k` of Step `s` | One transition `t(s, k)` consuming from `s`'s input place(s) and producing into the input place(s) of each target Step |
| Outcome to several Steps | `t(s, k)` produces one token into each target's input place (AND-split) |
| Outcome to a final state | `t(s, k)` produces into `o`; the transition is labelled with the final state |
| Several Outcomes on one Step | Several transitions sharing input places (free choice, XOR-split) |
| Loop back | An Outcome whose target is an earlier Step; nothing special structurally |
| `minDistinctCompleters: N` | Compiled as one transition; the N-completion rule is a guard that holds until N completions are recorded |

Every Step's transitions consume all of that Step's input tokens, so a Step's activation is exactly "its input places are marked". The definition schema does not expose OR-joins; `join: any` is a merge (each arrival is its own activation), and `join: all` is a synchronizing AND-join. This restriction is what keeps verification tractable and keeps the net free-choice, and it is deliberate.

A Case's `state` column stores the marking as `{ [placeId]: tokenCount }`. Terminal: the marking is exactly `{ o: 1 }`.

### Stage derivation

`stages_after` on each firing is the list of Step ids `s` such that every input place of `s` holds at least one token. For a `join: all` Step with some but not all inputs marked, the Step is not a Stage, but the UI shows it under the active Stages as "waiting for X" by inspecting which inputs are marked; that inspection is done by the engine and returned as `waitingOn: { stepId, arrived: StepId[], missing: StepId[] }[]` alongside stages, never as raw places.

### Firing an Outcome

`fire(definition, state, request)` where `request = { stepId, activationId, outcome, actor, channel, evidenceIds, formResponseIds, policyVersionIds, completersSoFar }` returns either `{ ok: true, stateAfter, stagesAfter, waitingOn, activated: Activation[] }` or `{ ok: false, reason: GuardFailure }`. The engine is pure: it never reads the database. The service layer loads the inputs, calls the engine inside one serializable transaction, and writes the results.

### Guard evaluation order

Guards are checked in this order and the first failure is returned. Every failure is recorded as an `audit_events` row of kind `guard_rejected` (never as a firing).

1. **Structural.** The Step's transitions are enabled in the current marking, and the `activationId` matches the current activation of that Step.
2. **Outcome valid.** The named Outcome exists on the Step. For `autoRoute` Steps the engine chooses the Outcome from `when` conditions; a request naming an Outcome on such a Step is rejected.
3. **Actor kind.** On a `decision` Step, the Actor's kind is `member` or `external_participant`. Agents, Automations, API tokens acting as themselves, and System are rejected here regardless of eligibility. This guard has no configuration and cannot be disabled.
4. **Eligibility.** The Actor satisfies at least one `eligible` entry, as resolved by the service layer and passed in.
5. **Separation of duties.** The Actor is not among the recorded completers of any Step in `distinctFrom`; for `minDistinctCompleters`, the Actor has not already completed this activation.
6. **Requirements.** Forms, Evidence minimum, and Policy citations are present for this activation.
7. **Deadline is not a guard.** A Step may be completed after its deadline; the lateness is visible in history.

### Timers and escalation

A deadline is a timer on the activation. The engine does not keep clocks; the service layer stores `due_at` on the Assignment and a scheduled job checks it. When the job finds an overdue Assignment with an `escalation` rule, it calls the engine's `escalate(definition, state, stepId, activationId)` which returns the new Assignment to create; the service writes an `escalated` firing. Escalation never changes the marking.

### Compensation

`compensate(definition, state, firingId)` is valid only when `definition.compensation` is set and the named firing is a decision-step completion on the current Case. It produces a `compensated` firing whose `stateAfter` is the marking with the tokens produced by the compensated firing removed (if still present) and one token placed into the `returnTo` Step's input place, or the initial marking on `restart`. If the tokens produced by the original firing have already been consumed downstream, compensation is refused with a plain-language reason: "Later Steps have already been completed. Start a new Case instead."

### Firing record

The engine's result is written to `firing_log` as specified in the [data model](data-model.md). The service layer adds `actor_id`, `channel`, ids of Evidence, Form responses, and Policy versions, `run_id` when present, and `occurred_at`.

## Part C: verification findings catalog (conditions are internal; messages are user-facing)

Verification runs on `check-process`, on every editor change (debounced, client-side or via `check-process`), and on `save-process-version`, which refuses to save if any finding is `blocking`. The report is `{ findings: Finding[], explored: { states: number; capped: boolean } }` where `Finding = { code, level, message, stepIds?, path? }`. `message` is the only thing shown to users. `path` is a list of Step names, joined with " → " in messages.

Exploration is explicit-state over the reachability graph, capped at 50,000 markings and 4 tokens per place (ADR 0002). Data conditions on Outcomes are treated as non-deterministic: every Outcome is considered possible.

| Code | Level | Condition | Message template |
|---|---|---|---|
| `completes` | ok | From every reachable marking, `{o:1}` is reachable | "Every case reaches a final decision." |
| `cannot-complete` | blocking | Some reachable marking cannot reach `{o:1}` | "A case can get stuck after {path}. From there no Step can be completed." |
| `leftover-work` | blocking | `o` reachable with other places marked | "A case can reach a final decision while '{step}' is still waiting. Every branch must finish or be closed before the case ends." |
| `dead-step` | warning | Some Step's transitions are never enabled in any reachable marking | "'{step}' can never be reached. Check the Outcomes that are supposed to lead to it." |
| `dead-outcome` | warning | A specific Outcome's transition never fires | "The '{outcome}' outcome of '{step}' can never be chosen." |
| `mandatory-bypass` | blocking | With the mandatory Step's transitions removed, a marking with an `approved` final transition is still reachable | "A case can be approved without passing '{step}', which is marked as required, on the path {path}." |
| `mandatory-not-on-approval` | ok | Mandatory Step verified | "Every approved case passes through '{step}'." |
| `no-start` | blocking | `start` is empty or names an unknown Step | "The process has no first Step." |
| `unknown-step` | blocking | An Outcome targets a Step id not in `steps` | "'{step}' leads to '{target}', which does not exist." |
| `no-final` | blocking | No Outcome anywhere targets a final state | "No Step leads to a final decision. At least one Outcome must approve, reject, or close the case." |
| `no-eligible-completer` | blocking | A task or decision Step has an empty `eligible` list | "'{step}' has no one who can complete it." |
| `non-human-decision` | blocking | A decision Step lists an `agent` or `automation` eligibility | "'{step}' is a decision, so it must be completed by a person. Remove '{name}' from who can complete it." |
| `autoroute-on-decision` | blocking | `autoRoute` set on a decision Step | "'{step}' is a decision and cannot choose its own outcome." |
| `autoroute-incomplete` | warning | `autoRoute` Step whose `when` conditions do not cover all cases or overlap | "'{step}' routes automatically, but some cases may match no outcome or more than one. Add a default outcome." |
| `sod-self-reference` | blocking | `distinctFrom` names the Step itself | "'{step}' cannot require a different completer from itself." |
| `sod-unreachable-reference` | warning | `distinctFrom` names a Step that cannot precede this one on any path | "'{step}' must be completed by someone other than the completer of '{other}', but '{other}' never happens first." |
| `sod-unverified` | ok (informational) | Any `distinctFrom` or `minDistinctCompleters` present | "Separation-of-duties rules are enforced when each Step is completed. Whether enough eligible people exist is not checked here." (ADR 0002 records this deferral.) |
| `join-partial-return` | ok (informational) | A `join: all` Step has an upstream branch that can loop back before the join | "'{step}' waits for {arrived}. If one of them returns the case to an earlier Step, the other's result is kept." |
| `deadline-without-escalation` | ok (informational) | Deadline set, no escalation | "'{step}' has a deadline but no escalation. Overdue assignments will be flagged but not reassigned." |
| `exploration-capped` | warning | State cap reached | "This process is large enough that not every path could be checked. Findings above are reliable; absence of findings is not." |
| `unused-attribute` | ok (informational) | A Process Attribute is referenced by no condition, form, or eligibility | "The field '{attribute}' is not used by any Step." |

Rules for messages: Step and Outcome names are quoted; paths list Step names; no code identifiers; no engine vocabulary. Each template has a fixture in the engine test suite that renders it and asserts the banned-word check passes.

## Part D: versioning and migration

- Saving creates a new `process_versions` row with `version_number = previous + 1` and stores the verification report with it. The header's `current_version_id` moves to the new version. New Cases start on the current version.
- In-flight Cases keep their `process_version_id` and continue to run on that definition. Nothing about a save affects them.
- A new version may carry a `migration_map`: `{ from: StepId, to: StepId }[]` mapping Stages in the previous version to Stages in the new one, plus `{ dropped: StepId[] }` for Stages that have no destination. Step ids that are unchanged map implicitly.
- `migrate-case` (confirmation required) checks that every Stage the Case is currently in has a mapping, translates the Case's position, verifies that the resulting position can still reach completion in the new version, and writes a `migrated` firing with `stateBefore` in the old version and `stateAfter` in the new one. The Case's `process_version_id` changes in the same transaction. Open Assignments for dropped Stages are cancelled with a reason; Assignments for mapped Stages are re-created against the new Step's rules.
- A Case that has passed a Step which the new version marks `mandatory` is not re-routed through it. The Audit package for that Case shows both versions and the migration firing between them.
- Compensation after migration returns to Steps in the new version.

## Part E: what the engine does not decide

The engine is pure and knows nothing about time, people, or storage. The service layer owns:

- Resolving `Eligibility` entries to concrete Actor ids at activation (Role membership, Party links) and passing the resolved set to `fire` for the eligibility guard.
- Creating Assignments for each activation: one per eligible Actor when the list is short, or one unassigned Assignment claimable by any eligible Actor when it is long (threshold configurable per Organization, default 5).
- Notifications, magic links, and click-to-approve emails.
- Wall-clock handling of deadlines and escalation jobs.
- Loading Evidence, Form responses, and Policy versions and pinning the Policy versions in force at completion.
- Writing the firing, Decision projection, Stage projection, events, and audit rows in one transaction.

## Related

- [Glossary](glossary.md), [Data model](data-model.md), [Audit package](audit-package.md), [API surface](api-surface.md)
- ADR 0002 (pure engine, verification on save), ADR 0003 (no undo on decisions; compensation)
