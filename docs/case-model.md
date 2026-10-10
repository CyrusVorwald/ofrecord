# Case model

A Case is a matter that must reach a defensible outcome. It accumulates facts, Evidence, Decisions, and Conditions while the people responsible for it change. Given the current facts, Evidence, Policy, and Decisions, the engine answers what Requirements remain, who is authorized to discharge them, and what the organization is entitled to do. The template a Case runs under is in [Process definition](process-definition.md).

## Evaluation

One pure function:

```
evaluate(state, now, actor?, reader?) →
  requirements[]: { id, name, kind, enforcement, origin, status, stageId, whyRequired, whyYouMayAct, blockedBy[], satisfiedBy[],
                    needsReconfirmation[], waivedBy?, remaining: { needed, decided, pending, sentence }, dueAt?, dueOn?, dueSentence,
                    overdue, waitingOn[], eligible[], barred[], evidence: { needs[], missing[], stale[], superseded[] },
                    outcomes[]: { name, effect, rationaleRequired }, reasonHelp, explanation }
  conditions[]:   { id, text, owner, verifier, blocks, status }        // 2
  stages[]:       { id, status: not_entered | active | complete | ended, open[], explanation }   // ended, unless complete, once the Case has ended
  milestones[]:   { id, reached, blockedBy[], explanation }
  ended?:         { state, reason?, at }
  blockers[]:     what blocks completion, one sentence per fact
  headline:       whom the Case waits on and for what, to the reader; null once ended
  waitingOnYou[]: the Requirements waiting on the reader
  actions[]:      what the Actor may do now
```

`state` holds the definition the Case runs under, its current facts and the history of fact changes, Evidence, Decisions, Requirement changes, reassignments, when each Requirement opened, the Policy versions with effective dates, the service-resolved eligible Actors per Requirement, and display names, the Project's among them; `actor` is the acting Actor with the permissions it holds; `reader` is the Actor the sentences address; `now` is supplied. Nothing else is read. Supersession of Decisions and Evidence is derived from the events in `state`; the stored pointers are projections the service writes from command results. When a Milestone was reached or lost is read from history entries, not recomputed. Evaluation never reads a model or a Check run (A): a Check's answer changes no applicability, no status, and no satisfaction, and the evaluation of a state is the same whether or not Checks ran.

Requirement status is `not_applicable`, `blocked` (a dependency unsatisfied, a Stage not entered, or a Return it made still pending), `open`, `satisfied`, `waived`, `vetoed`, `needs_reconfirmation`, `withdrawn` (it stopped applying, or was removed by command or migration), or `ended` (it was still `open`, `blocked`, or `needs_reconfirmation` when its Case ended: "Approval ended with the case.", waiting on no one and missing nothing; every other status is kept, so the record still says what was satisfied and waived). Blocking outranks needing reconfirmation: a Requirement whose Decision is affected while a dependency does not hold is `blocked`, and the affected Decision is still listed. `remaining` reads as decided and pending: "1 of 2 technical reviews; 1 pending". From `afterHours` past its deadline, while it is still to be worked, the Actors a Requirement's escalation names join `eligible`, `waitingOn`, and the actions (2); a read as of an earlier instant lists none of them. `eligible` excludes Actors a separation-of-duties rule bars, who are listed under `barred` with the reason, so no one is asked who would be refused.

The sentences a page needs are part of the result, so a client composes none. `explanation` says why a Requirement stands as it does, and `dueSentence` its deadline, apart ("It is due on 30 September 2026."; from a fact, "It is due on 30 September 2026, 6 months after Audit accepted.", once passed "It was due on 30 September 2026, 6 months after Audit accepted.", or "It has no deadline until Audit accepted is set."); `dueOn` is the day a deadline from a fact names, which falls due at the next midnight UTC (`dueAt`). `whyYouMayAct` says why the reader may act, for a Requirement they are asked on or may decide ("You hold the Approver role in Purchasing.", "This requirement was reassigned to you.", "This requirement was escalated to you on 3 May 2026."). Each Outcome says whether it needs a reason, and `reasonHelp` says so for the reason field ("Needed for Return and Reject." or "Optional."). `stageId` names the Stage that holds a Requirement whatever its status. The blockers say each fact once ("The Approved milestone waits for Approval, which is waiting on you."), and `headline` says in one sentence whom the Case waits on and for what ("Waiting on you for Approval and on Rowan Reviewer for Legal review."). A Milestone is named in a sentence as "the Approved milestone". The same result drives worklists, progress, authorization to act, Milestone and Stage state, and the Case page. Every state is explainable: what blocks completion, why a Requirement applies (the tests or rule matched, the facts read, the Policy versions in force, those a rule table it reads cites among them: "Legal review applies when Vendor risk is high, under Procurement policy. Amount is 30,000 and Vendor is new. Vendor risk is high: rule 2 matched. New vendors at 25,000 or more need legal review."; when no rule matched, "No rule of Vendor risk matched, so it is standard."; for a table with no result, "Vendor risk has no result: rules 1 and 2 match, and only one may." (2)), why this person may act and under which authority, what a proposed change would invalidate, and what remains after a decision. An explanation shown to a reader calls that reader "you" ("Waiting on you and Sam Lee."); a read as of an instant and the Audit package name everyone.

## Case lifecycle

A Case is active from `start-case`. It ends when a command makes a final Milestone reached that was not reached before it, judged under the definition in force before the command (`approved` or `closed`), when an Outcome rejects (`rejected`), or by `close-case` with a reason (`closed`). After a reopening, it also ends when a command settles it, a final Milestone reached and no Requirement open, blocked, or awaiting reconfirmation, where it was not settled before the command; it ends in that Milestone's state. The end is recorded in history by the command that caused it, so a later re-evaluation never un-ends a Case; if one command would end it in more than one way, closed wins over rejected, and rejected over a final Milestone. An ended Case refuses every command but `reopen-case` (Phase 2) with "This case ended on {date} as {state}." Its facts, Evidence, Decisions, and history stay readable.

`reopen-case` (Phase 2) returns an ended Case to active, with a reason. A reopened Case is evaluated afresh: Attributes that changed while it was ended are recorded as changed then, so Decisions they affect need reconfirmation under the impact policy. Requirements that ended with the Case take their status again. A reopened Case whose final Milestone is still reached stays active until a command settles it, reaches one again, or closes it; an added Requirement already blocks every final Milestone. A rejected Case's rejecting Decision stays in the history and satisfies nothing, so its Requirement waits on its deciders again. Reopening resets no deadline, so a Requirement that was past due when the Case ended is overdue again. It refuses a Case that has not ended ("This case has not ended, so it cannot be reopened.").

## Commands

Every change to a Case is a command with a `preview` that returns the evaluation difference before anything is written: "This introduces Legal review and requires Budget review to reconfirm. Approval remains valid." A Requirement it introduces that no one is able to act on is said apart, in `unattended`, so a person sees it before acting: "No one is currently able to act on Insurance check." Names are the registry names; `case_history.command` stores them with underscores.

| Command | Effect | Authority |
|---|---|---|
| `start-case` | creates the Case from a Record and an intake Form response, or from inline values that create both | `project.write` |
| `decide` | records a Decision with an Outcome, rationale, and cited Evidence; a `returns` Outcome also supersedes the deciding Requirement's own earlier satisfying Decisions, so it stays open; a delegate decides on another Actor's behalf under delegation (2), below | `project.assignments.complete` plus eligibility; or office authority or delegation (2) |
| `reconfirm` | a currently eligible Actor affirms one Decision against the current Evidence; the Requirement clears when every affected unsuperseded Decision is reconfirmed or replaced; refused for a Decision that is not affected or is superseded | as `decide`, including separation of duties |
| `add-evidence` | binds a ready Document Version or a Form response toward the Case, optionally toward a Requirement in a role; a newer item for the same Document or Form toward the same Requirement and role supersedes the earlier one | `project.write` |
| `set-fact` | changes a Case Attribute value | `project.write` |
| `reevaluate` | System, in a job per open Case after the Record change commits; recorded only when a Record Attribute change alters applicability, affects a Decision for this Case, or moves a deadline; otherwise nothing is written | none |
| `add-requirement`, `remove-requirement` | changes the Requirement set; a discretionary Requirement by id, or an inline definition verified like a saved one, including for dependency cycles; a Requirement added by command, even one the definition knows, blocks every final Milestone and `close-case` until satisfied, waived, or withdrawn; `mandatory` and `strict` cannot be removed, and a Requirement is not removed while its dependencies do not hold | `route` |
| `waive-requirement` | marks a Requirement waived, with a reason; refused for `strict` and while its dependencies do not hold | waive |
| `override-veto` (2) | supersedes a veto, with a reason; it is a person's act: the engine refuses any Actor that is not a person, whatever its permissions, and the API refuses a call made with an API token | override |
| `reassign` | changes who is asked, without touching Decisions; the new assignee must be eligible and not barred by separation of duties (`reassign-barred`); refused under `all`; kept through a Return, cleared by `reopen-requirement` or a removal | `project.assignments.manage`, or the assignee where the Requirement allows (under a Role policy, any eligible Actor) |
| `claim-assignment` (2) | takes an open pool Assignment under an `any` rule for the caller, who must be eligible and not barred; recorded as `reassign` to the caller with authority `eligibility`, whatever `reassignableByAssignee` says; the caller may release their own claim by a `reassign` to no one; a pool under `atLeast` or `all` is not claimed, since one person cannot answer for it | eligibility |
| `reopen-requirement` | reopens a satisfied, waived, or vetoed Requirement; its Decisions become superseded; dependents follow the impact policy | `route` |
| `close-case` | ends the Case as `closed`, with a reason | `route` |
| `reopen-case` (2) | returns an ended Case to active, with a reason | `route` |
| `migrate-case` | applies a newer Process version's difference; a Requirement the newer version leaves out is withdrawn, one the Case added from the running version included, and its Decisions are superseded and kept in the history | `route` |

Commands are idempotent by key, serialized per Case, and refused with a plain-language reason when authority or preconditions fail. A `decide` that cites superseded Evidence is refused. Share recipients' commands are executed by the service under the owning Organization's session after the Share scope and eligibility checks, and record the recipient as Actor.

**Held submits (A).** A Check set to `require` holds a submit: `start-case`, or a satisfying `decide` on a submission Requirement. The hold is a precondition the service checks, not a rule of the evaluation. Before the transaction the service runs any `require` Check in scope that has no stored run over the current inputs; inside it, under the Case row lock, it compares the stored runs' input hashes with the rows it has locked. The command proceeds when each such Check has a current run that raised no concern, or is named in the command's `check_overrides` with a reason from a person; otherwise it is refused with `check-held`, or `check-stale` when the inputs changed after the run. The history entry names the runs it rested on and carries each override. The same stored runs always give the same answer. Details are in [Assisted submission](assisted-submission.md).

A Decision is superseded by `returns` (never a veto), `reopen-requirement`, `override-veto`, `remove-requirement`, and a `migrate-case` that removes its Requirement. `reconfirm` never supersedes. A later satisfying Decision on an already satisfied Requirement is recorded, does not change the count, and its other effects apply; open Assignments toward a satisfied Requirement are closed as no longer needed.

## Decisions

A Decision means: this Actor, exercising this authority, made this judgement about this Evidence under this Policy. It records the acting Actor, the Actor acted for when on behalf, the Outcome and its effect, the Evidence ids cited, the Policy versions in force, the rationale, the deadline at the time, and the time. Decisions are immutable; whether one still satisfies its Requirement is a determination the evaluation makes from the impact policy and later commands. A superseded Decision points to the command that superseded it and is shown against the Evidence it cited.

## Impact

Evidence superseding cited Evidence, a fact change, the reopening of a dependency, or a migration that tightened the Requirement is governed by the impact policy. A Decision is affected when such an event comes after it and after its latest reconfirmation: Evidence it cited was superseded; an Attribute its Requirement's applicability reads changed; a direct dependency was reopened or returned; or its Requirement was migrated. `reconfirm` sets the Requirement to `needs_reconfirmation` while its unaffected Decisions alone do not satisfy it and affected ones exist, until each affected Decision is reconfirmed or replaced by a new Decision; `keep` leaves it satisfied. A Requirement that needs reconfirmation still accepts new Decisions. A Decision that cites a stale but not superseded Version is untouched. Applicability changes withdraw or introduce Requirements, and the preview names them. Reconfirmation is one tap with no rationale, and it is the recorded reaffirmation: materiality is the impact policy's to say, in advance, by kind of change and per Requirement, and no response records that a change does not affect a Decision. A cited Policy with no version in force on the day refuses the Decision and is shown as a blocker beforehand.

## Authority

| Authority | Meaning | Source |
|---|---|---|
| eligibility | may work toward a Requirement | the assignment policy |
| office (2) | may decide for an office | `member_offices` plus the Role the policy names |
| delegation (2) | may decide on behalf of another Actor | an active delegation |
| route | may add, remove, or reopen Requirements; close, reopen, or migrate a Case | `project.route`, or, to add a discretionary Requirement by its id, a Role its `plannableBy` names (2) |
| waive | may waive a `mandatory` or `standard` Requirement | `project.waive` |
| assignments.manage | may reassign any Assignment | `project.assignments.manage` |
| assignee | may reassign their own Assignment where the Requirement allows | the assignment policy |
| project.write | may change a Case's data (`start-case`, `set-fact`, `add-evidence`) | `project.write` |
| system | the System Actor's own commands | the System Actor |
| override (2) | may supersede a veto | `project.override` |
| check (A) | may satisfy a submission or acknowledgement Requirement | a Check on the Requirement whose setting in force is `decide` |

**Delegation** (Phase 2). A delegate decides on the delegator's behalf where the delegator is eligible; the Decision and its history entry record both, with authority `delegation`. Separation of duties bars the decision when either Actor is barred. The delegator keeps their own authority.

Agents and Automations (Phase 3) act through the same commands under the same checks and `decide` only on `submission` and `acknowledgement` Requirements.

The Check Actor (A) is one Actor of kind `check` per Organization. It decides through the same `decide` command, under the same Case row lock and the same checks, with authority `check` and channel `check`, and only on `submission` and `acknowledgement` Requirements that carry a Check set to `decide`. It records the Requirement's first satisfying Outcome and cites the Evidence its runs read. It never returns, rejects, reconfirms, waives, or overrides, receives no Assignment, and is never listed as waited on. Separation-of-duties rules count it as a decider like any other, and every Check of the Organization decides as this one Actor. Below its threshold, in a sample, or when the model is away, the Requirement waits on the people its assignment policy names.

## Execution core (internal)

Each Case Requirement stores `not_applicable | open | satisfied | waived | vetoed | withdrawn`; `blocked`, `ended`, and `needs_reconfirmation` are derived, stored as `open`, `open`, and `satisfied`. Commands run in one transaction under the `cases` row lock: load, evaluate, check authority, read what the body names, apply, evaluate again, append history, rewrite projections, enqueue events; the events are the transaction's last write. A command that reads its Record under a lock, `reopen-case`, takes the Record's share lock before the Case's row lock, the order every Record write uses, so the two never deadlock. Deadlines and escalations (2) are durable jobs; each fires as a wake-up call that reads the engine's evaluation, never a stored status. External effects leave through the outbox after commit, so a delivery failure never loses a Decision, a retried command never decides twice, and concurrent Decisions on one Requirement serialize under the lock.
