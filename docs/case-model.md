# Case model

A Case is a matter that must reach a defensible outcome. It accumulates facts, Evidence, Decisions, and Conditions while the people responsible for it change. Given the current facts, Evidence, Policy, and Decisions, the engine answers what Requirements remain, who is authorized to discharge them, and what the organization is entitled to do. The template a Case runs under is in [Process definition](process-definition.md).

## Evaluation

One pure function:

```
evaluate(definition, facts, evidence, decisions, requirementChanges, policies, eligibility, authorities, now) →
  requirements[]: { id, name, kind, status, whyRequired, blockedBy[], satisfiedBy[], remaining, dueAt, eligible[] }
  conditions[]:   { id, text, owner, verifier, blocks, status }        // 2
  stages[]:       { id, status: not_entered | active | complete, open[] }
  milestones[]:   { id, reached, reachedAt?, lostAt?, blockedBy[] }
  actions(actor)[]
  explanation: plain-language sentences for each of the above
```

`policies` are versions with effective dates; `eligibility` is the service-resolved set of Actors per Requirement; `authorities` is what the acting Actor holds; `now` is supplied. Nothing else is read.

Requirement status is `not_applicable`, `blocked` (a dependency unsatisfied, a Stage not entered, or a return pending), `open`, `satisfied`, `waived`, `vetoed`, `needs_reconfirmation`, or `withdrawn`. `remaining` reads as decided and pending: "1 of 2 technical reviews; 1 pending".

The same result drives worklists, progress, authorization to act, Milestone and Stage state, and the Case page. Every state is explainable: what blocks completion, why a Requirement applies (the tests or rule matched, the facts read, the Policy versions in force), why this person may act and under which authority, what a proposed change would invalidate, and what remains after a decision.

## Case lifecycle

A Case is active from `start-case`. It ends when a final Milestone is reached (`approved` or `closed`), when a `rejects` Decision is made (`rejected`), or by `close-case` with a reason (`closed`). An ended Case refuses every command but `reopen-case` (Phase 2) with "This case ended on {date} as {state}." Its facts, Evidence, Decisions, and history stay readable.

## Commands

Every change to a Case is a command with a `preview` that returns the evaluation difference before anything is written: "This introduces Legal review and requires Budget review to reconfirm. Approval remains valid." Names are the registry names; `case_history.command` stores them with underscores.

| Command | Effect | Authority |
|---|---|---|
| `start-case` | creates the Case from an intake Form response | `project.write` |
| `decide` | records a Decision with an Outcome, rationale, and cited Evidence | `project.assignments.complete` plus eligibility; or office authority or delegation (2) |
| `reconfirm` | a currently eligible Actor affirms one Decision against the current Evidence; the Requirement clears when every affected unsuperseded Decision is reconfirmed or replaced | as `decide` |
| `add-evidence` | binds a ready Document Version or a Form response toward the Case, optionally toward a Requirement in a role; a newer item for the same Document or Form toward the same Requirement and role supersedes the earlier one | `project.write` |
| `set-fact` | changes a Case Attribute value | `project.write` |
| `reevaluate` | System; recorded when a Record Attribute change alters applicability or impact for this Case | none |
| `add-requirement`, `remove-requirement` | changes the Requirement set; `mandatory` and `strict` cannot be removed | `route` |
| `waive-requirement` | marks a Requirement waived, with a reason; refused for `strict` and while its dependencies do not hold | waive |
| `override-veto` (2) | supersedes a veto, with a reason | override |
| `reassign` | changes who is asked, without touching Decisions | `project.assignments.manage`, or the assignee where the Requirement allows |
| `reopen-requirement` | reopens a satisfied, waived, or vetoed Requirement; its Decisions become superseded; dependents follow the impact policy | `route` |
| `close-case` | ends the Case as `closed`, with a reason | `route` |
| `reopen-case` (2) | returns an ended Case to active, with a reason | `route` |
| `migrate-case` | applies a newer Process version's difference | `route` |

Commands are idempotent by key, serialized per Case, and refused with a plain-language reason when authority or preconditions fail. A `decide` that cites superseded Evidence is refused. Share recipients' commands are executed by the service under the owning Organization's session after the Share scope and eligibility checks, and record the recipient as Actor.

A Decision is superseded by `returns`, `reopen-requirement`, `override-veto`, `remove-requirement`, and a `migrate-case` that removes its Requirement. `reconfirm` never supersedes. A later satisfying Decision on an already satisfied Requirement is recorded, does not change the count, and its other effects apply; open Assignments toward a satisfied Requirement are closed as no longer needed.

## Decisions

A Decision means: this Actor, exercising this authority, made this judgement about this Evidence under this Policy. It records the acting Actor, the Actor acted for when on behalf, the Outcome and its effect, the Evidence ids cited, the Policy versions in force, the rationale, the deadline at the time, and the time. Decisions are immutable; whether one still satisfies its Requirement is a determination the evaluation makes from the impact policy and later commands. A superseded Decision points to the command that superseded it and is shown against the Evidence it cited.

## Impact

Evidence superseding cited Evidence, a fact change, or the reopening of a dependency is governed by the impact policy, which names the effect on Decisions that cited the Evidence, depended on the fact, or sit downstream: `reconfirm` sets the Requirement to `needs_reconfirmation` until each affected Decision is reconfirmed or replaced; `keep` leaves it satisfied. Applicability changes withdraw or introduce Requirements, and the preview names them. Reconfirmation is one tap with no rationale.

## Authority

| Authority | Meaning | Source |
|---|---|---|
| eligibility | may work toward a Requirement | the assignment policy |
| office (2) | may decide for an office | `member_offices` plus the Role the policy names |
| delegation (2) | may decide on behalf of another Actor | an active delegation |
| route | may add, remove, or reopen Requirements; close, reopen, or migrate a Case | `project.route` |
| waive | may waive a `mandatory` or `standard` Requirement | `project.waive` |
| override (2) | may supersede a veto | `project.override` |

Agents and Automations (Phase 3) act through the same commands under the same checks and `decide` only on `submission` and `acknowledgement` Requirements.

## Execution core (internal)

Each Case Requirement stores `not_applicable | open | satisfied | waived | vetoed | withdrawn`; `blocked` and `needs_reconfirmation` are derived. Commands run in one transaction under the `cases` row lock: load, evaluate, check authority, apply, evaluate again, append history, rewrite projections, enqueue events. Deadlines are durable jobs. External effects leave through the outbox after commit, so a delivery failure never loses a Decision, a retried command never decides twice, and concurrent Decisions on one Requirement serialize under the lock.
