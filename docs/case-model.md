# Case model

A Case is a matter that must reach a defensible outcome: a clearance, an acquisition, an application, an investigation. It accumulates facts, Evidence, Decisions, and Conditions, and the people responsible for it change while it is open. Given the current facts, Evidence, Policy, and Decisions, the engine answers what Requirements remain, who is authorized to discharge them, and what the organization is entitled to do. The template a Case runs under is in [Process definition](process-definition.md).

## Evaluation

One pure function evaluates a Case:

```
evaluate(definition, facts, evidence, decisions, requirementChanges, eligibility, authorities, now) →
  requirements[]: { id, name, kind, status, whyRequired, blockedBy[], satisfiedBy[], remaining, dueAt, pausedSince?, eligible[] }
  conditions[]:   { id, text, owner, verifier, blocks, status }
  stages[]:       { id, status: not_entered | active | complete, open[] }
  milestones[]:   { id, reached, reachedAt?, lostAt?, blockedBy[] }
  actions(actor)[]
  explanation: plain-language sentences for each of the above
```

`eligibility` is the service-resolved set of Actors per Requirement; `authorities` is what the acting Actor holds; `now` is supplied. Nothing else is read.

Requirement status is one of `not_applicable`, `blocked` (a dependency unsatisfied, a Stage not entered, or a return pending), `open`, `satisfied`, `waived`, `vetoed`, `needs_reconfirmation`, `withdrawn`. `withdrawn` means the Requirement stopped applying or was withdrawn with a Stage; nothing about it failed. `vetoed` means a decider judged against it and no `override` or `reopen` has superseded that judgement. `remaining` reads as decided, pending, and no longer needed: "2 of 3 technical reviews; 1 pending", "Security office not yet represented".

The same result drives worklists, progress, authorization to act, Milestone and Stage state, and the Case page. No surface computes any of these independently. Every state is explainable: what blocks completion, why a Requirement applies (the matched rule, its reason, the facts read, the Policy versions in force), why this person may act and under which authority, what a proposed change would invalidate, which deadlines are paused and why, and what remains after a decision.

## Case lifecycle

A Case is active from `start`. It ends when a final Milestone is reached (`approved` or `closed`), when a `rejects` Decision is made (`rejected`), or by `close` with a reason (`closed`). An ended Case accepts one command, `reopen-case`, under `route` authority with a reason; every other command is refused with "This case ended on {date} as {state}." Its facts, Evidence, Decisions, and history stay readable.

Milestones are derived, so a later reopen, return, veto, or reconfirmation need un-reaches one; history keeps when it was first reached and when it was lost. Only `reopen-case` undoes a final Milestone.

## Commands

Every change to a Case is a command. Each has a `preview` that returns the evaluation difference before anything is written: "This introduces Security clearance and requires Legal clearance to reconfirm. Final approval remains valid."

| Command | Effect | Authority |
|---|---|---|
| `start` | creates the Case from an intake Form response | `project.write` |
| `decide` | records a Decision with an Outcome, rationale, cited Evidence, and for `satisfies_with_condition` a Condition | `project.assignments.complete` plus eligibility, office authority, or delegation |
| `reconfirm` | the original decider, or someone holding the same authority, affirms a Decision against the current Evidence | as `decide` |
| `add-evidence` | binds Evidence to the Case, optionally toward a Requirement in a role: a ready Document Version, a Form response, a fact, or a reference; a newer item for the same Document, Form, or Attribute toward the same Requirement and role supersedes the earlier one and applies the impact policy | `project.write` |
| `set-fact` | changes an Attribute value; re-evaluates applicability and applies the impact policy | `project.write` |
| `add-requirement`, `remove-requirement` | changes the Case's Requirement set; `strict` and `mandatory` cannot be removed | `route`, or `plannableBy` for discretionary Requirements |
| `waive` | marks a Requirement satisfied by authority, with a reason; refused for `strict`, and while the Requirement's dependencies are unsatisfied | `waive` |
| `override` | supersedes a veto, with a reason | `override` |
| `reassign` | changes who is asked, without touching Decisions | `project.assignments.manage`, or the assignee where the Requirement allows |
| `reopen` | reopens a satisfied, waived, or vetoed Requirement; its Decisions become superseded | `route` |
| `close`, `reopen-case` | ends the Case as `closed` with a reason; returns an ended Case to active | `route` |
| `migrate` | applies a newer Process version's difference as add and remove commands | `route` |
| `delegate`, `revoke-delegation` (Phase 2) | lets an Actor decide on behalf of another for a scope and period | the delegator |

Commands are idempotent by key, serialized per Case, and refused with a plain-language reason when authority or preconditions fail. A `decide` that cites superseded Evidence is refused; `add-evidence` refuses a Document Version that is not ready. Exceptions (waive, override, remove) are commands with reasons and history entries.

## Decisions

A Decision means: this Actor, exercising this authority, made this judgement about this Evidence under this Policy. It records the acting Actor, the represented office or person when acting on behalf, the Outcome and its effect, the Evidence ids cited, the Policy versions in force, the rationale, the Condition created, the deadline at the time, and the time. Decisions are immutable. Whether a Decision still satisfies its Requirement is a separate determination the evaluation makes from the impact policy and later commands; a superseded Decision carries a pointer to the command that superseded it and is shown against the Document Versions it cited.

A Decision recorded after its Requirement is already satisfied is accepted and recorded. Its `satisfies` effect does not change the count; `returns`, `vetoes`, `rejects`, and `satisfies_with_condition` apply as for any Decision. When a Requirement becomes satisfied, open Assignments toward it are closed as no longer needed.

## Impact

New Evidence superseding cited Evidence, a fact change, or the reopening of a dependency neither silently inherits prior Decisions nor invalidates them. The impact policy names the effect on Decisions that cited the changed Evidence, depended on the changed fact, or sit downstream of the reopened Requirement: `reconfirm` sets the Requirement to `needs_reconfirmation` until a `reconfirm` or a new Decision; `keep` leaves it satisfied. Applicability changes withdraw or introduce Requirements, and the preview names them.

## Authority

| Authority | Meaning | Source |
|---|---|---|
| eligibility | may work toward a Requirement | the assignment policy |
| office | may decide for an office | membership in the office Party with the Role the policy names (Phase 2) |
| delegation | may decide on behalf of another Actor | an active delegation (Phase 2) |
| route | may add, remove, or reopen Requirements; close, reopen, or migrate a Case | `project.route` |
| waive | may waive a `mandatory` or `standard` Requirement | `project.waive` |
| override | may supersede a veto | `project.override` |

Eligibility is the set of Actors who may work toward the Requirement. An Assignment may be claimed by one eligible Actor, who becomes its assignee of record; claiming never restricts who may decide. Agents and Automations act through the same commands under the same checks: `add-evidence`, `set-fact` where an Automation is permitted, and `decide` only on `submission` and `acknowledgement` Requirements. Nothing non-human satisfies a `review` or `approval`.

## Execution core (internal)

Each Case Requirement is a small state machine over stored status `not_applicable | open | satisfied | waived | vetoed | withdrawn`; `blocked` and `needs_reconfirmation` are derived. Commands are handled in one transaction under the `cases` row lock: load state, evaluate, check authority, apply, evaluate again, append the history entry, rewrite projections, enqueue events. Deadlines are durable jobs rescheduled when a clock pauses or resumes. External effects leave through the outbox after commit; a delivery failure never loses a Decision, a retried command never decides twice, and two concurrent Decisions on one Requirement serialize under the lock. State is truth; history is evidence.
