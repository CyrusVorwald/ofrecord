# Process definition

The schema users author (Part A), how the engine executes and verifies it (Parts B and C, **internal**), and versioning (Part D). Parts marked internal use engine vocabulary; nothing in them is quoted on a user-facing surface.

## Part A: the schema

A Process version's `definition` holds one `ProcessDefinition`. The editor, `check-process`, templates, and later `draft-process` all produce and consume this shape. The zod schema in code is authoritative for validation; this document is authoritative for meaning. All references between the definition and other entities are by slug or name, so a definition is portable between Organizations.

```ts
type ProcessDefinition = {
  schemaVersion: 1;
  name: string;
  description?: string;
  start: StepId;                // the intake Step
  steps: Step[];
  attributes?: string[];        // slugs of Process-scoped Attributes
};

type StepId = string;           // stable within the Process across versions

type Step =
  | { id: StepId; name: string; kind: "intake" | "task" | "decision";
      description?: string;
      mandatory?: boolean;      // no path reaches `approved` without completing this Step
      join?: "any" | "all";     // default "any"
      outcomes: Outcome[];
      rules: StepRules }
  | { id: StepId; name: string; kind: "route";
      join?: "any" | "all";
      routes: { when: Condition; to: Target }[];
      otherwise: Target };      // required; evaluated top to bottom, first match wins

type Outcome = { name: string; to: Target };
type Target = StepId | StepId[] | { final: "approved" | "rejected" | "closed" };

type StepRules = {
  eligible: Eligibility[];      // at least one
  requires?: {
    forms?: string[];           // Form slugs; a response bound as Evidence for this activation
    evidence?: { min: number };
  };
  cites?: string[];             // Policy slugs; the version in force at completion is recorded
  distinctFrom?: StepId[];      // completer must differ from the completers of these Steps
  deadlineHours?: number;       // from activation
  allowReassign?: boolean;      // default true for task, false for decision
  requireSignIn?: boolean;      // completion via emailed link is refused; default from deployment profile
};

type Eligibility =
  | { role: string }            // Role name
  | { members: string[] }       // Member emails
  | { partyAttribute: string }  // Attribute slug on the Record; resolves to the Party's External Participant
  | { agent: string }           // task Steps only
  | { automation: string };     // task Steps only

type Condition = {
  attribute: string;            // Attribute slug on the Record or Case
  op: "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "isSet" | "isNotSet";
  value?: unknown;
};
```

Meaning:

- **Kinds.** `intake` starts the Case and usually requires a Form. `task` is work without judgement: attach, acknowledge, fill a form. `decision` chooses between Outcomes and may be completed only by a Member or External Participant. `route` has no completer: the System completes it on activation using its conditions.
- **Outcomes.** A Step with one Outcome is completed by "done". `to` names one Step, several Steps (all activate in parallel), or a final state.
- **Join.** `any`: the Step activates on each arrival. `all`: the Step activates once every incoming connection has arrived since it last completed.
- **Mandatory** is checked against `approved` only.
- **Eligibility** is resolved when the Step activates (to create the Assignment) and checked again at completion. `agent` and `automation` on a `decision` Step are a blocking finding.
- **Requires** is checked at completion against Evidence bound to this activation.
- **Cites** records the Policy versions in force at the completion instant. The completer does not supply them.
- **Separation of duties** compares the completer against every recorded completer of the named Steps on this Case, across all activations. Applies to Agents and Automations as to humans.
- **Deadline** sets `due_at` on the Assignment. An overdue Assignment is flagged and emits an event. Completion after the deadline is allowed and visible in history.

### Example: purchase request

```json
{
  "schemaVersion": 1,
  "name": "Purchase request",
  "start": "intake",
  "steps": [
    { "id": "intake", "name": "Submit request", "kind": "intake",
      "outcomes": [{ "name": "Submit", "to": "triage" }],
      "rules": { "eligible": [{ "role": "Member" }], "requires": { "forms": ["purchase-request"] } } },

    { "id": "triage", "name": "Route by amount", "kind": "route",
      "routes": [{ "when": { "attribute": "amount", "op": "gte", "value": 10000 }, "to": ["legal_review", "budget_review"] }],
      "otherwise": "manager_approval" },

    { "id": "legal_review", "name": "Legal review", "kind": "decision", "mandatory": true,
      "outcomes": [{ "name": "Clear", "to": "final_approval" }, { "name": "Object", "to": "final_approval" }],
      "rules": { "eligible": [{ "role": "Legal" }], "cites": ["procurement-policy"], "deadlineHours": 72 } },

    { "id": "budget_review", "name": "Budget review", "kind": "decision",
      "outcomes": [{ "name": "Funds available", "to": "final_approval" }, { "name": "Funds not available", "to": "final_approval" }],
      "rules": { "eligible": [{ "role": "Finance" }], "requires": { "evidence": { "min": 1 } } } },

    { "id": "final_approval", "name": "Final approval", "kind": "decision", "join": "all",
      "outcomes": [
        { "name": "Approve", "to": { "final": "approved" } },
        { "name": "Return to requester", "to": "intake" },
        { "name": "Reject", "to": { "final": "rejected" } }
      ],
      "rules": { "eligible": [{ "role": "Approver" }], "distinctFrom": ["intake"], "cites": ["delegation-of-authority"] } },

    { "id": "manager_approval", "name": "Manager approval", "kind": "decision",
      "outcomes": [
        { "name": "Approve", "to": { "final": "approved" } },
        { "name": "Return to requester", "to": "intake" },
        { "name": "Reject", "to": { "final": "rejected" } }
      ],
      "rules": { "eligible": [{ "role": "Manager" }], "distinctFrom": ["intake"] } }
  ]
}
```

Verification reports one blocking finding: "A case can be approved without passing 'Legal review', which is marked as required, on the path Submit request → Route by amount → Manager approval → Approve." The author removes `mandatory` from Legal review or routes small purchases through it. This definition is the first fixture in the engine test suite.

"Return to requester" exists only on the two approval Steps. If Legal review could return the Case to intake while Budget review was still pending, a Budget result would be left waiting when the Case came around again, and verification would report that a case can end with work left over. Parallel branches converge before anything loops back.

## Part B: execution (internal)

### Compilation

A definition compiles to a workflow net: one source place `i`, one sink place `o`, every node on a path between them.

| Construct | Net |
|---|---|
| Case start | `i` → silent transition → input place of `start` |
| Step with `join: any` | one input place; every incoming connection produces into it |
| Step with `join: all` | one input place per incoming connection; the Step's transitions consume one token from each |
| Outcome (or route branch) | one transition consuming the Step's input tokens and producing into each target's input place |
| Target with several Steps | the transition produces one token into each (AND-split) |
| Final state | the transition produces into `o`, labelled with the final state |
| Loop back | an Outcome targeting an earlier Step |

Verification requires the net to be **safe**: no reachable state holds more than one token in any place. A Step that can be reached again while already waiting is a blocking finding. This makes "the current activation of a Step" well defined.

### Position and activations

A Case's `position` is `{ tokens: { [placeId]: 0 | 1 }, visits: { [stepId]: n } }`. When a Step activates, `visits[stepId]` increments and the activation id is `${stepId}#${n}`. Stages are the Steps whose input places all hold a token. A `join: all` Step with some inputs marked is reported as `waitingOn: { stepId, arrived[], missing[] }`, never as places.

### Firing

```ts
fire(definition, position, request) → { ok: true, positionAfter, stagesAfter, waitingOn, activated: { stepId, activationId }[] }
                                     | { ok: false, reason: GuardFailure }
request = { stepId, activationId, outcome?, actor: { id, kind }, channel, eligible: boolean,
            priorCompleters: { [stepId]: actorId[] }, evidence: { kind, formSlug? }[], attributeValues }
```

The engine is pure. The service loads the inputs, calls `fire` inside one transaction that holds the `cases` row lock, and writes the results.

Guards, in order; the first failure is returned and the service records it in `audit_events`:

1. **Structural.** The Step is active and `activationId` is its current activation.
2. **Outcome.** Named Outcome exists. `route` Steps take no Outcome; the engine evaluates routes against `attributeValues`.
3. **Actor kind.** On a `decision` Step the Actor is a Member or External Participant. Not configurable.
4. **Channel.** If `requireSignIn`, the channel is not `email`.
5. **Eligibility.** `eligible` is true, as resolved by the service.
6. **Separation of duties.** The Actor is not in `priorCompleters` for any Step in `distinctFrom`.
7. **Requirements.** Required Forms and Evidence minimum are present.

`route` Steps are fired by the service as the System Actor immediately after activation, in the same transaction.

### Deadlines

The engine keeps no clock. The service stores `due_at`; a job flags overdue Assignments and emits `assignment.overdue`. Escalation and compensation are reserved firing kinds for later phases.

## Part C: verification (internal conditions, user-facing messages)

Verification runs on `check-process` and `save-process-version`, which refuses to save if any finding is blocking. Report: `{ findings: { code, level, message, stepIds?, path? }[], explored: { states, capped } }`. Only `message` is shown to users; paths are Step names joined with " → ".

Exploration is explicit-state over the reachability graph, capped at 50,000 states. Route conditions are treated as non-deterministic. When exploration is capped, `ok`-level findings are suppressed.

| Code | Level | Condition | Message |
|---|---|---|---|
| `completes` | ok | `{o:1}` reachable from every reachable state | "Every case reaches a final decision." |
| `cannot-complete` | blocking | some reachable state cannot reach `{o:1}` | "A case can get stuck after {path}. From there no Step can be completed." |
| `leftover-work` | blocking | `o` marked with another place marked | "A case can reach a final decision while '{step}' is still waiting." |
| `reactivation` | blocking | a place would receive a second token | "'{step}' can be reached again while it is still waiting, on the path {path}." |
| `dead-step` | warning | Step never enabled | "'{step}' can never be reached." |
| `dead-outcome` | warning | Outcome never fires | "The '{outcome}' outcome of '{step}' can never be chosen." |
| `mandatory-bypass` | blocking | with the Step's transitions removed, an `approved` transition is still reachable | "A case can be approved without passing '{step}', which is marked as required, on the path {path}." |
| `mandatory-holds` | ok | mandatory Step verified | "Every approved case passes through '{step}'." |
| `no-final` | blocking | no target is a final state | "No Step leads to a final decision." |
| `unknown-reference` | blocking | a Step, Role, Form, Policy, or Attribute named in the definition does not exist | "'{step}' refers to '{name}', which does not exist." |
| `no-eligible-completer` | blocking | empty `eligible` on intake, task, or decision | "'{step}' has no one who can complete it." |
| `non-human-decision` | blocking | `agent` or `automation` on a decision Step | "'{step}' is a decision, so it must be completed by a person." |
| `sod-self-reference` | blocking | `distinctFrom` names the Step itself | "'{step}' cannot require a different completer from itself." |
| `sod-unreachable-reference` | warning | `distinctFrom` names a Step that never precedes this one | "'{step}' must be completed by someone other than the completer of '{other}', but '{other}' never happens first." |
| `sod-unverified` | ok | any `distinctFrom` present | "Separation-of-duties rules are enforced when each Step is completed. Whether enough eligible people exist is not checked." |
| `exploration-capped` | warning | cap reached | "This process is large enough that not every path could be checked. Findings above are reliable; absence of findings is not." |

Each template has a fixture that renders it and asserts the banned-word check passes.

## Part D: versioning and migration

- Saving creates `process_versions` row `n+1` with its report and moves `current_version_id`. New Cases start on the current version; in-flight Cases are unaffected.
- A new version may carry `migration_map: { from: StepId, to: StepId }[]`. Unchanged Step ids map implicitly.
- `migrate-case` translates the Case's position: every waiting Step, and every partially arrived `join: all` input, must map to a Step in the new version. If anything has no destination, migration is refused with the Steps named. The translated position must be able to reach completion. Success writes a `migrated` firing and changes `process_version_id` in the same transaction; open Assignments are re-created against the new rules.
- A Case that has already passed a Step the new version marks mandatory is not re-routed.

## Part E: what the service owns

Resolving `Eligibility` to Actors; creating one Assignment per activation; notifications and magic links; deadline jobs; loading Evidence and pinning Policy versions in force; writing the firing, projections, events, and audit rows in one transaction; firing `route` Steps as the System.
