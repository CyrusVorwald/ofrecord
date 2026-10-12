# Core depth plan

The slice deepens the engine and the Case model for Phase 2: deadlines from a fact, escalation, applicability composition and rule tables, vetoes and their override, `strict`, claim, `reopen-case`, `requires.forms`, Conditions, delegation, and two reads across Cases. It adds no port, adapter, or service; its new tables are `delegations` and `audit_package_cases`. Every acceptance row below passes and every package has landed, C5 last on 2026-10-10, so the slice is complete; what it leaves is listed at the end, each item with what brings it forward.

Like the other specifications, this plan capitalizes the terms the glossary defines; every sentence quoted as the product's follows "How the product writes".

## Patterns

Each package applies a known pattern, recorded in `DECISIONS.md` by C0.

- Deadlines from a fact are calendar-month arithmetic that clamps to the month's last day, as java.time's `plusMonths` and PostgreSQL's `date + interval '6 months'` do. They fire as durable timers do in workflow engines (Temporal's timers, BPMN timer events): the job is a wake-up call that reads the current state when it fires, never a copy of the rule.
- Escalation is BPMN's non-interrupting timer boundary event on a user task: when the timer fires, a second party is asked and the task stays where it was. An SLA breach adds an assignee without changing state.
- Applicability and rule tables are DMN decision tables, called rule tables in the product: FEEL-style unary tests, the hit policies unique, any, first, and collect, and a table that breaks its hit policy giving no result, as DMN gives null. The overlap, conflict, unreachable, and gap checks sweep each input's interval boundaries, as in the DMN analysis work of Calvanese, Dumas, Maggi, Montali, and colleagues: one value for each stretch between the bounds the rules name, input by input, with neighbouring stretches that leave the same rules merged, under a limit past which a check is taken to pass.
- A veto blocks however many approvals there are, as Gerrit's −2 holds a change against any number of +2s. Its override is break-glass: a named permission held by people, a reason required, and the act recorded.
- Claim is "assign to me" from a shared queue, as Jira and Zendesk offer it.
- `reopen-case` is reopening as issue trackers do it (Jira's reopen transition, GitHub's reopen): a transition back to active with a reason, the record of the end kept. A Case ends on a transition into a final Milestone, an occurrence, never on the level of one being reached.
- Conditions are conditional approval as planning permission grants it: approved subject to conditions, each discharged when its owner submits and the authority accepts.
- Delegation is acting on behalf of, as SAP's substitution rules and Workday's delegations hand over approvals for an absence: a period, a scope, both names recorded on the act.
- A Party's Cases are a related list, as a CRM shows a record's related records. A package over several Cases records its population and selection, as an auditor documents a sample.

## Starting points in the code

- A deadline is `dueAtOf(openedAt, deadlineHours)` (`engine/src/evaluate/requirements.ts:181-182,195`). `persist.ts` writes `case_requirements.due_at` when it changes (`persist.ts:283,299-306`); `repairProjections` never writes it (`service/src/cases/projections.ts:392-460`). The `deadline` job is queued only when an Assignment row opens (`projections.ts:201-215`), so a due date that moves, by a fact or by a `migrate-case` that changes `deadlineHours`, gets no new job.
- The `deadline` job gives up unless the stored status is `open` (`jobs/kinds/deadline.ts:36-41`), a second copy of the engine's overdue rule (`requirements.ts:281`, `isWorkable` in `status.ts`). A Requirement awaiting reconfirmation is stored as `satisfied`, so it is never told overdue, against Process definition, Deadlines.
- `assignments.due_at` has no UPDATE grant (`migrations/0013:46`). Three readers take it as the live deadline: `list-assignments` sorts and filters on it (`cases/reads.ts:508-534`), `namedAssignment` computes `overdue` from it for `get-assignment` and the Case page (`cases/detail.ts:53`), and the as-of Assignment read returns it (`cases/as-of.ts:64`). The Case list reads `case_requirements.due_at` and already counts awaiting reconfirmation (`reads.ts:151`). Process health computes deadlines from history alone (`processes/health.ts:162-165`), which cannot see a fact.
- A re-evaluation that changes nothing writes nothing; its change test reads applicability and affected Decisions only (`engine/src/commands/data.ts:110-117`, `cases/reevaluate.ts:46`).
- Desired Assignments are keyed by Requirement and assignee (`engine/src/projections.ts:69`; `cases/projections.ts:96-97`), and the engine emits at most one pool per Requirement (`engine/src/projections.ts:42-50`), so a second pool on a Requirement would overwrite the first.
- `recordEnding` (`engine/src/commands/run.ts:188-212`) ends a Case whenever a final Milestone is reached and the Case has not ended, a level rule. The end is also read from history outside the engine: the as-of Case row (`cases/load-state.ts:161-163`), whether a Case waits in a Stage (`processes/health.ts:192`), and how a submission settled (`checks/score.ts:111-118`). `reevaluateCase` skips an ended Case (`reevaluate.ts:22`) and `afterRecordChange` queues open Cases only (`records/index.ts:621`), so facts that change while a Case is ended record no fact change.
- Admin's permissions are an explicit list (`service/src/permissions.ts:190-205`), written into `roles.permissions` once per Organization and never updated (`organization/writes.ts:26-27`); the System Actor's permissions derive from it (`permissions.ts:223-224`).
- Every history row is written with `on_behalf_of_actor_id` NULL (`persist.ts:249`); the Decision row writes the acted-for Actor (`persist.ts:326`), and the history sentence already reads the column (`engine/src/history-sentence.ts:134`).
- The database's value lists already hold `vetoed`, `vetoes`, `satisfies_with_condition`, `override_veto`, `reopen_case`, and origin `condition`. Not yet: `condition_requirement_ids`, `delegations`, `project.override` in `permissionNames` (`schemas/src/lists.ts:86-101`), `delegation` and `override` in `authorities` (`schemas/src/actors.ts:20-29`). The definition schema's objects are strict and reject every Phase 2 field. No field of `Outcome` refers to `ConditionSpec` (`process-definition.md:93-106`), a gap in the spec.
- `audit_packages.case_id` is NOT NULL, and `audit_packages_select` admits read-all holders and the readers of an own Case (`migrations/0017`). The generator version is `ofrecord-audit-package/7`.

## Work packages

### C0. Specification and plan

The sentences each package names below go into their specifications before the package's code; this plan becomes `docs/core-depth-plan.md` with a row in `docs/README.md` and a pointer from the roadmap. The glossary gains Escalation ("an additional Assignment made when a Requirement stays overdue; never a state change") and its Reopen row widens to the Case. The roadmap says that offices, listed in Phase 2, wait for a plan of their own. `DECISIONS.md` records the patterns above and the decisions below.

### C1. Deadlines from a fact, and escalation

Spec: Process definition, Schema (`Requirement`), Meaning (Deadlines), Verification; Case model, Evaluation (`dueAt`, `dueSentence`, `overdue`, `eligible`, `whyYouMayAct`), Commands (`reevaluate`), Execution core; Data model, Projections; API, Notices and Events.

Sentences:
- "A deadline counted from a fact is the fact's date plus the months and days given, on the same day of the month, or the month's last day when it has fewer. It falls due at the next midnight UTC after that day." Schema: `deadlineFrom?: { fact: string; months?: number; days?: number }`.
- "It follows the fact: a change to the fact moves it, and a fact not set means no deadline yet. A Return does not move it, and `reopen-requirement` does not reset it, since it is not counted from the opening."
- Deadlines: "A deadline that moves is recorded: the change that moved it names the Requirement, the new deadline, and the old one." Case model `reevaluate` (`case-model.md:46`) gains "or moves a deadline".
- "Escalation adds the people its policy names to those asked, `afterHours` after the deadline passes, while the Requirement is still to be worked. It changes no status and writes no history entry. Those it adds are eligible, as any Assignment makes its assignee, and decide under separation of duties. It needs a deadline, and a reset deadline resets it."

Engine:
- `dates.ts` (about 60 lines): `addCalendar(date, months, days)` with clamping, and the day parse C2a reuses. `dueAtOf` becomes the deadline of a Requirement read from the state: `{ dueAt?, dueOn?, escalatesAt? }`; `dueOn` lets the sentence name the day.
- `dueSentence` gains "It is due on 30 September 2026, 6 months after Audit accepted." and "It has no deadline until Audit accepted is set." Definition sentences: "due 6 months after Audit accepted"; "escalated to anyone with the Finance lead role 48 hours after it is overdue". Change sentence: "Budget review is now due 9 months after Fiscal year end, not within 72 hours."
- Findings, each with a fixture: `deadline-fact-type` (blocking) "{requirement} counts its deadline from {attribute}, which is not a date."; `deadline-twice` (blocking) "{requirement} has two deadlines. Keep one."; `deadline-empty` (blocking) "{requirement} counts its deadline from {attribute} but adds no time to it."; `escalation-without-deadline` (blocking) "{requirement} escalates after its deadline but has none."; `escalation-to-same` (warning) "{requirement} escalates to the people it already asks." `unknown-reference` and `unsatisfiable` extend to `deadlineFrom.fact` and `escalation.to`.
- The moved deadline: `reevaluate`'s change test (`data.ts:110-117`) adds "a deadline moved", so the move goes through the ordinary persist path and is recorded. `HistoryEntry` gains `deadlines`, the deadline of each Requirement the command set or moved, and the history sentence renders a move: "Budget review is now due on 30 September 2026, not 31 August 2026."; "Budget review has no deadline now."
- Escalation: the state gains `escalationEligibility[requirementId]`, resolved by the service as `eligibility` is. When `now` reaches `escalatesAt` and the Requirement is workable, those Actors join `eligible`, `waitingOn`, and `actions`, barred Actors left out, and the desired Assignments gain the escalation's, marked `via: "escalated"`. `whyYouMayAct`: "Budget review was escalated to you on 3 May 2026." The time rule lives in the engine, so an as-of read before the escalation lists no one it added.
- The Assignment key becomes Requirement, assignee, and Role (`projections.ts:69`), and `reassignedRequirements` follows it, so a second pool, on another Role, can be asked; the data model already says "a pool moved to another Role is a new row" (`data-model.md:102`).
- `noticeLead("assigned", …)` takes `escalated` as it takes `returned`: "Budget review is overdue and was escalated to you." No new notice kind.

Service:
- The job keeps its name, `deadline`, and gains `kind: "due" | "escalate"`, defaulting to `due`, keyed `deadline:<row>:<kind>:<at>`; jobs already queued keep working. It is queued where `persist.ts` writes a changed `case_requirements.due_at`, for both kinds, and no longer where an Assignment opens.
- When it fires it loads the Case and reads the engine's evaluation: `due` emits `assignment.overdue` and the `overdue` notice when the Requirement is `overdue` with that deadline; `escalate` runs `repairProjections` under the Case row lock when the escalation is due, which opens the rows and sends the `assigned` notice with the escalated lead. The reconfirmation defect goes with the stored-status guard.
- `resolveEligibility` also resolves `escalation.to`. The reconcile matches by Requirement, assignee, and Role (`projections.ts:96-97,116-118`).
- Readers: `list-assignments` sorts and filters on the Requirement row's `due_at` (`reads.ts:508-534`); `namedAssignment` (`detail.ts:53`) and the as-of Assignment read (`as-of.ts:64`) take the Requirement's deadline; `assignments.due_at` stays the deadline when the row opened, which the Assignments CSV prints. Process health takes the deadline the history records (`deadlines`), and for entries written before C1, which carry none, `deadlineHours` from the opening, which was then the only kind (`health.ts:162-165`).

Web: the requirement card's "Due" choice (hours after it opens, or months and days after a date Attribute) and "Escalate" (a policy and hours). The Case page shows `dueSentence` and the timeline's sentences unchanged. Audit package: the timeline prints the moved-deadline sentence; a Case whose deadline never moved prints the same.

Tests: engine "counts a deadline in calendar months from a date fact, clamping to the month's last day"; "falls due at the next midnight UTC"; "moves the deadline when the fact changes and drops it when cleared"; "a return keeps a fact deadline"; "a moved deadline is recorded with its sentence"; "asks the escalation policy after the delay, changes no status, and records nothing"; "an escalated decider is barred by separation of duties"; "two pools on one requirement are both asked"; a fixture per finding. Service: "a record change that moves only a deadline records it and queues a new deadline job"; "an old deadline job does nothing"; "a requirement awaiting reconfirmation is told overdue"; "the escalate job opens one assignment and sends one assigned notice"; "list-assignments orders by the moved deadline"; "health counts a fact deadline overdue"; `rebuild-projections` gives the rows the live path gave; the notice snapshot for the escalated lead.

### C2a. Applicability composition, ranges, dates, and rule tables evaluated

Spec: Process definition, Schema (`Applicability`, `UnaryTest`, `Literal`, `RuleTable`), Meaning (Applicability, Rule tables), Verification (`test-type-mismatch`, `applicability-explained`).

Sentences: "A `{ date }` literal compares with a date fact by day." "A table whose hit policy its matching rules break, two rules under `unique` or different results under `any`, gives no result, as DMN gives null." "The rule checks refuse at save a table whose matching rules could break its hit policy (two rules that can both match under `unique`, rules that can match with different results under `any`), so at run time a table without a result is one no rule matched and `otherwise` does not cover; such a Requirement does not apply, as one whose fact is not yet set does not."

Engine: `any` and `not` in `evaluate/applicability.ts`; ranges with open ends; date literals through `dates.ts`; tables under the four hit policies; `whyRequired` names the matched rule's `reason`; `test-type-mismatch` for dates and ranges; `unknown-reference` for a table; `rule-overlap` under `unique` and `rule-conflict` under `any`, each pair of rules tried at the bounds their entries name; the definition sentence "when Amount is at least 25,000 or Vendor is new". Service: `References.attributes` already carries types. Web: the engine's sentences, read only; tables authored through the API.

Tests: a fixture per finding; "a first-hit table explains the rule it matched"; "a unique table two rules match gives no result"; "a unique table with two matching rules is refused at save"; the date boundary; Stryker's floor holds.

### C2b. The rule findings

C2b must land in the release: the save-time checks are what make a run-time no-result safe. C2a carries `rule-overlap` and `rule-conflict`, which refuse what gives no result; C2b carries the rest.

Spec: Process definition, Verification (`rule-unreachable`, `rule-gap`), with a message for each and the sentence "Inputs with declared values are covered when every combination of declared values and ranges between the bounds the rules name matches a rule." Verification gains: "The rule checks sweep each input's interval boundaries; they explore the table's inputs, not a Case's states, so ADR 0002 holds. A gap check names at most the first ten gaps."

Engine: the sweep and its two findings, blocking under the hit policy each concerns, on C2a's pairwise trial. Tests: a fixture per finding.

### C3. Vetoes, override, strict, and claim

Spec: Process definition, Meaning (Outcomes, Enforcement, Milestones), Verification (`mandatory-bypass`); Case model, Evaluation (`vetoed`), Commands (`override-veto`, `claim-assignment`), Decisions, Authority; Tenancy, Permissions and Roles (`project.override`, and Admin's list); API, Safety tiers, Processes and Cases (`claim-assignment` notes: recorded as `reassign`).

Sentences:
- "A Return never supersedes a veto; only `override-veto` and `reopen-requirement` do." "A later satisfying Decision by the vetoer does not lift the veto." "A vetoed Requirement is neither waived nor removed." "After an override, the Requirement stands by its other unsuperseded Decisions: satisfied if they meet its rule, otherwise open."
- "`override-veto` is a person's act: the engine refuses any Actor that is not a person, whatever its permissions, and the API refuses a call made with an API token."
- "`claim-assignment` takes an open pool Assignment under an `any` rule for the caller, who must be eligible and not barred. It is recorded as `reassign` to the caller with authority `eligibility`, whatever `reassignableByAssignee` says. The caller may release their own claim, a `reassign` to no one. A pool under `atLeast` or `all` is not claimed, since one person cannot answer for it."
- Tenancy: Admin's row lists its permissions, `project.override` among them, in place of "all".

Engine:
- Status `vetoed` from the latest unsuperseded vetoing Decision; Milestones requiring it are blocked: "The Approved milestone waits for Legal review, which Rowan Reviewer vetoed."
- `override-veto` with preview and one change kind, `overridden { requirementId, decisionId, reason }`, mirroring `reopened`; history "Ada Approver overrode the veto on Legal review: {reason}." Refused to a non-person by the engine itself; refusal `vetoed` "Legal review was vetoed. Override the veto or reopen it first."
- `strict` refused by waive and remove, reusing the `mandatory` refusal with the enforcement in its sentence; `mandatory-bypass` names strict.
- `claim` is an input of the `reassign` handler with its refusals, and the claimer's release joins `reassignRefusal` (`actions.ts:97-99`); history "Sam Lee took Budget review."
- `permissionNames` and `authorities` gain `project.override` and `override`.

Db: a data migration appending `project.override` to each Organization's built-in Admin row; `builtinRoles.Admin` gains it, which gives it to the System Actor, and the engine's person check refuses the System anyway.

Service: the `override-veto` contract (tier 4, confirmation template) and `claim-assignment` (tier 2); `case.requirement_changed`. Web: "Override veto" in the requirement's menu with Reason, preview, and the tier-4 confirmation; "Take" on a pool row in My work and on the Case page when `actions` carry it; a "Release" on one's own claim; command palette entries for each (Principle 6); the emailed page's `vetoes` Outcome with its required reason, with no script (Principle 5).

Tests: engine "a veto blocks the milestone however many approved"; "a return does not lift a veto"; "override restores satisfaction from the other decisions"; "the engine refuses override-veto by the system"; "waive and remove refuse a vetoed requirement"; "strict cannot be waived or removed"; "claim reassigns an any pool to the caller under eligibility and the history says took"; "claim under atLeast and under all is refused"; "the claimer releases a claim the requirement does not let assignees reassign". Service: "override-veto by an API token answers 403"; "the migration gives an existing organization's admin project.override"; a registry test per operation.

### C4. Reopen case, `requires.forms`, and `plannableBy`

Spec: Case model, Case lifecycle, Commands, Impact; Process definition, Meaning (Reason, Milestones), Schema (`requires.forms`, `plannableBy`); Case model, Authority (`route`'s source); Data model (`reopen_case`); API (tier 3); Audit package, Summary and Timeline.

Sentences:
- "A Case ends when a command makes a final Milestone reached that was not reached before it, when an Outcome rejects, or by `close-case`." A Case never reopened ends exactly as today, since an active Case never has a final Milestone already reached.
- `reopen-case` stays "returns an ended Case to active, with a reason". "A reopened Case is evaluated afresh: Attributes that changed while it was ended are recorded as changed then, so Decisions they affect need reconfirmation under the impact policy." "Requirements that ended with the Case take their status again." "A reopened Case whose final Milestone is still reached stays active until a command reaches one again or closes it; an added Requirement already blocks every final Milestone." "A rejected Case's rejecting Decision stays in the history and satisfies nothing, so its Requirement waits on its deciders again."
- "`requires.forms` names Forms whose response must be added toward the Requirement, as `requires.documents` names document types."
- Authority: `route`'s source widens to "`project.route`, or for a discretionary Requirement a Role its `plannableBy` names".
- Audit package: "The Summary lists each end and each reopening."

Engine: change kind `case_reopened`; `analysis.ended` is the latest `ended` with no later `case_reopened`; `recordEnding` takes the final Milestones reached before the command (none at `start-case`) and ends on a transition only; `reopen-case` records the changed Attributes as fact changes, as `reevaluate` does; preview "This reopens the case.", and its consequence "Reopening Case 4 returns it to active."; refusal `not-ended`; history "Ada Approver reopened the case: {reason}." `requires.forms` (about 60 lines): the missing sentence "The Vendor questionnaire response is missing.", `unknown-reference` for the Form, the definition and change sentences. `plannableBy`: the state gains `plannable[requirementId]`, resolved by the service as `eligibility` is; about 40 lines.

Service: the `reopen-case` contract (tier 3, `project.route`); the service passes the Attributes whose values changed since `ended_at`; persist sets `final_state` and `ended_at` to NULL; notices dropped while it was ended stay dropped; the reconcile opens new Assignments. The readers of the end move to the engine's rule: `load-state.ts:161-163`, `health.ts:192`, `score.ts:111-118`. Web: "Reopen case" in an ended Case's header menu and the command palette; "Forms" on the requirement card. Audit package: the Summary prints each end and reopening (`reopenings`, absent when none).

Tests: engine "every existing fixture's evaluation is unchanged"; "a reopened case whose final milestone is still reached stays active until a requirement added to it is satisfied"; "a rejected case reopened waits on its approver"; "a fact changed while the case was ended puts a decision reading it into reconfirmation on reopen"; "an as-of read before the reopening shows the case ended"; "a requirement with requires.forms is not satisfied without the form response"; "a plannableBy role may add the requirement and others may not". Service: "reopen-case clears final_state and opens assignments"; "health counts a reopened case as waiting in its stage"; "score reads a rejected case reopened as open"; determinism over a reopened Case; a never-reopened package keeps its bytes.

### C5. Conditions

Spec: Process definition, Schema (`Outcome.condition?: ConditionSpec`), Meaning (Conditions, Milestones), Verification; Case model, Evaluation (`conditions[]`), Decisions, Case lifecycle; Data model (origin `condition`, `condition_requirement_ids`); Audit package, sections 4 and 9.

Sentences:
- "An Outcome with effect `satisfies_with_condition` carries a `condition`; the author sets its owner, verifier, and what it blocks." "The decider writes the condition's text, required as a reason is; the `text` the author gave the `condition` is the hint the Assignment shows before work starts (Principle 3)."
- "A Condition is two `mandatory` Requirements of origin `condition`, `<requirement>-condition-<n>-provide` and `-verify`; the verifier's acknowledgement depends on the owner's submission. Those ids are reserved: `duplicate-id` refuses a Requirement that takes one."
- "A Condition blocks its named Milestone, or under `closure` every final Milestone and `close-case`, and nothing else; it is not an added Requirement."
- "A Condition still open is withdrawn when the Decision that created it is superseded, by whatever supersedes it."

Engine: Conditions reuse the `added` change with `origin: "condition"` and a spec snapshot (`commands/requirements.ts:52-60`); `requirementSet` maps it to the third origin, which `analyzeMilestones` leaves out of the added rule (`requirements.ts:97-109,222-223`) and which blocks only what the Condition names; withdrawal falls out of supersession; `conditions[]`; `close-blocked` names the Condition. Findings: `condition-missing` (blocking) "{outcome} on {requirement} sets a condition but says nothing about it."; `unknown-reference` for `blocks`; `non-human-judgement` for the verifier. History: "Ana Ruiz chose Approve with conditions on Legal review: Provide the insurance certificate."

Db: no column; the Decision's history entry holds the Requirements of its Condition, which the Audit package reads. Service: `decide` takes `condition_text`; persist writes the two `case_requirements`; the owner is asked, the notice carrying the hint; confirmation "Approve with conditions satisfies Legal review and sets the condition Provide the insurance certificate." Web: a "Condition" field under the reason for an Outcome that sets one, described by its hint; the Case page shows a Condition as its two Requirements, the owner's `whyRequired` saying what it blocks. Audit package: section 4 names the Conditions created; CSV `condition_requirement_names`.

Tests: engine "a condition blocks the named milestone until verified"; "closure blocks close-case"; "a return on the deciding requirement withdraws its open conditions"; "reopen and migration withdraw them too, and an override leaves a condition beside a veto standing"; "a definition taking a reserved id is refused"; a fixture per finding. Service: the decide-with-condition registry test; the scan for bare ids.

### C6. Delegation

Spec: Case model, Commands (`decide` and `reconfirm` on behalf), Decisions, Authority; Process definition, Meaning (Satisfaction: "the decider is the Actor acted for"); Data model (`delegations`); Tenancy, Actors, Permissions and Roles; API (`delegate`, `revoke-delegation`, `list-delegations`, `on_behalf_of`).

Sentences:
- "A Member delegates in one Project, for some Requirement kinds and a period, to a Member who holds `project.cases.read_all` and `project.assignments.complete` there, so row-level security needs no change. One requester cannot cover for another, since the purchase request's Requester Role reads only its own Cases."
- "A delegate decides on the delegator's behalf where the delegator is eligible; the Decision and its history entry record both, with authority `delegation`." "Separation of duties bars the decision when either Actor is barred." "The delegator keeps their own authority."
- "A delegation is a soft write in the audit log. It creates no Assignment: My work lists the delegator's open Assignments to the delegate, marked 'For Sam Lee'."

Engine: the state gains the raw `delegations` (`from`, `to`, `kinds`, `startsAt`, `endsAt`, `revokedAt`), and the engine decides by `now` which hold, as it does for Policies' effective dates, so previews and as-of reads stay honest; no authorities map. `decide` and `reconfirm` take `onBehalfOf`, `deciderId` becomes it, and `HistoryEntry` gains `onBehalfOf`. Refusal `no-delegation` "Lee Park holds no delegation from Sam Lee for Budget review."; `whyYouMayAct` "Sam Lee delegated reviews to you until 9 May 2026."; separation of duties checks both Actors.

Db: `delegations` (`organization_id`, `project_id`, `from_actor_id`, `to_actor_id`, `requirement_kinds text[]`, `starts_at`, `ends_at`, `revoked_at`, `created_by_actor_id`); RLS Project-scoped; INSERT for one's own `from_actor_id` or under `project.assignments.manage`; UPDATE of `revoked_at` once under the frozen-columns guard; no DELETE; RLS and grants tests.

Service: `delegate`, `revoke-delegation`, `list-delegations` (tiers 2, 2, 1); `loadCase` passes the Project's delegations; persist writes `case_history.on_behalf_of_actor_id` from the entry (`persist.ts:249`); `list-assignments mine` adds the delegators' open Assignments under a delegation in force. Web: Settings, Delegations; "Decide for Sam Lee" when `actions` carry it; palette entries. Audit package: section 4 already prints on whose behalf.

Tests: engine "a delegate's decision counts as the delegator's"; "separation of duties bars a delegate who submitted"; "an expired or revoked delegation is refused"; "an as-of read after the revocation shows the decision made under it". Service: "a delegate without read_all is refused at delegate"; "the history entry records on whose behalf"; RLS; "revoked_at is set once".

### C7a. A Party's Cases

Sentences: "A Party's Cases are those whose Record is the Party, or whose Record or Case holds the Party in a current `record_reference` value." "`list-cases` takes `party_record_id`, which a View saves." "`list-record-cases` lists them across the Projects the reader sees, grouped by Project."

Db: a partial expression index on `attribute_values ((value->>'record_id'))` where `active_until IS NULL`, with an `EXPLAIN` assertion under RLS (leakproof operators only, the case-search precedent in `DECISIONS.md`). Service: one predicate, `casesNaming(recordId)`; reads only. Web: the record page's Cases section; the case list's Party filter. Tests: "list-cases by party lists cases whose record or facts name it"; "a case in a project the reader cannot see is absent"; the EXPLAIN test.

### C7b. An Audit package over several Cases

Sentences: "A package names Cases of one Project, by ids or by a `list-cases` filter resolved at the request and stored." "Asking for one needs `project.audit_package.generate`; it reads only Cases the requester can read, and a named id they cannot read is refused as not found." "Its requester always reads it; holders of `project.cases.read_all` read every package of the Project." "`as_of` must not be before any named Case started." "Each Case is read in its own transaction under its own share locks, in id order." "The file name is `project-{slug}-audit-{date}-{time}.zip`."

Db: `audit_packages.case_id` nullable; `audit_package_cases` (`organization_id`, `project_id`, `audit_package_id`, `case_id`, `position`, `created_by_actor_id`), insert-only (REVOKE UPDATE, DELETE; a line in the immutability test), RLS Project-scoped by the same rule; `audit_packages_select` gains `OR created_by_actor_id = app_actor_id()`, with a policy test. Service: `POST /projects/{p}/audit-packages` with `case_ids` or `filter`; the bundle loops over Cases under a combined cover and index. Web: "Audit package for these cases" on the case list. Tests: determinism over two Cases; "a requester without read_all reads their own package and no other"; "an as_of before a named case started is refused naming it"; a one-Case package keeps its bytes; the UUID scan.

## Decisions

Each is the reversible choice.

1. A fact deadline falls due at the next midnight UTC after its day; the evaluation carries `dueOn`. A time zone per Organization can come later.
2. `deadlineFrom` takes `months` and `days` from a `date` Attribute only; it follows the fact; `reopen-requirement` does not reset it.
3. A moved deadline is recorded through `reevaluate`'s change test and the ordinary persist path; there is no repair branch. Owner question 1.
4. One job, `deadline`, for due and escalate; it reads `overdue` and the escalation from the engine's evaluation, never stored statuses.
5. `assignments.due_at` stays the deadline as asked when the row opened; live reads take the Requirement's.
6. Escalation opens an ordinary Assignment, keyed by Role so a second pool can be asked, with the ordinary `assigned` notice and the engine's escalated lead.
7. Admin's permissions are an explicit list written once per Organization; C3's migration adds `project.override` to existing Admin rows, and the engine refuses `override-veto` by any non-person.
8. A Return never lifts a veto; waive and remove refuse a vetoed Requirement; override is one change kind, `overridden`.
9. `claim-assignment` is a `reassign` under `eligibility`, for `any` pools only, and the claimer may release it.
10. A Case ends on a transition into a final Milestone. `reopen-case` names no Requirements and has no refusal for a Milestone left reached. Owner question 2.
11. The author fixes a Condition's owner, verifier, and what it blocks; the decider writes its text. A Condition is withdrawn whenever its Decision is superseded, and its two Requirements have distinct, reserved ids.
12. A delegate holds read-all and `project.assignments.complete` in the Project; separation of duties binds both Actors; delegations reach the engine raw and are filtered there by `now`; they create no Assignment rows.
13. A multi-Case package stays within one Project; its requester and read-all holders read it.
14. The rule checks sweep one value per stretch between the bounds the rules name and walk the inputs in order, under one limit of 100,000 combinations shared with `unreachable-milestone`; past it nothing is refused, so a large table saves with the checks it had time for.
15. The rule-table editor waits; tables are authored through the API.
16. The Audit package's generator version moves once in the release, in the first package that changes what the package prints for some Case, and later packages of the release add to that version.
17. Migrations are numbered when their package lands, regenerated on rebase, since Drizzle chains each snapshot to the last. C3, C5, C6, C7a, and C7b carry one each.

OPEN_QUESTIONS candidates: whether a later supersession of a cited Decision affects the citing Case; how a portable definition names a Party.

## Order

C0 first. Then C1, C4, and C7a in parallel; they share `writing.test.ts`, `definition-sentences.ts`, `persist.ts`, `load-state.ts`, and `health.ts`, in different functions, and each rebases on the one before. Then C3, C2a (which reuses C1's `dates.ts`), and C7b. Then C6, after C1 and C3, since all three change who may decide, `decideRefusal`, and the "why you may act" sentence; and C2b beside it, which must land in the release. Then C5, after C3, since both widen `outcomeEffects`. The first usable cut is after C1 and C3: fact deadlines, escalation, vetoes, and claim on the purchase request.

As it ran: C0; C7a, C4, and C1 landed in that order after a parallel build (C1's rebase onto C4 resolved 22 conflicts); then C7b, C2a, and C3; then C2b and C6; then C5. Each package was built from a brief, reviewed twice, fixed subtractively, and verified on the merged tree before landing. The reviews changed the plan in five places, each recorded in the spec and in `DECISIONS.md`: a reopened Case ends again when a command settles it; the overlap and conflict refusals moved from C2b into C2a, so a run-time no-result means no rule matched and C2b became required; a Return cannot name a vetoed Requirement; a person holds one place on a Requirement whether they decide for themselves or for another; a Condition is withdrawn while the Requirement it was set on does not apply, and its verifier is never its submitter.

Working loop: each package follows `CLAUDE.md`: a plan naming the spec sections it implements and the tests that prove it, the build with its tests, and a review against the spec, in its own worktree, landing as one commit fast-forwarded to main.

## Acceptance rows

| # | Criterion | Test |
|---|---|---|
| C1 | A Requirement due 6 months after a date fact shows its day, moves when the fact changes with the move on the timeline, and is flagged and never enforced | engine fixture; service: `update-record` on the date records the move and queues a new deadline job; decide after the deadline succeeds |
| C2 | Nothing is silently overdue while awaiting reconfirmation | service: a reconfirmation Requirement past due emits `assignment.overdue` |
| C3 | An overdue Requirement escalates after the delay to a second Role, changing no status and writing no history, with one `assigned` notice whose lead says it was escalated | service: the escalate job, `assignment.created`, the notice snapshot, history count unchanged; engine: the escalated decider barred by separation of duties |
| C4 | Composed applicability, ranges, and dates evaluate, and a first-hit table explains the rule it matched | a fixture per finding; the date boundary |
| C5 | An overlapping unique table is refused at save, and a gap is named | fixtures per rule finding; `save-process-version` refused `blocking-findings` |
| C6 | A veto blocks a final Milestone however many approved; only a person with `project.override` sets it aside, with a reason | engine fixture; API: an API token answers 403; engine: the System is refused; migration test; history entry with reason |
| C7 | A pool Assignment under `any` is taken and released by an eligible Member; one under `atLeast` is not | engine fixtures; registry test |
| C8 | An ended Case reopens with a reason; a Case never reopened is unchanged; a fact changed while it was ended asks for reconfirmation; the Audit package shows it ended then reopened | engine fixtures; health and score tests; determinism over a reopened Case |
| C9 | A Requirement that names a Form is not satisfied until the Form response is added | engine fixture |
| C10 | A Decision with a Condition blocks its Milestone until the verifier accepts, and its open Conditions are withdrawn when it is superseded | engine fixtures; package section 4 names the Conditions created |
| C11 | A delegate decides for an absent approver; the Decision and history entry record both; separation of duties binds both | engine fixtures; registry test; RLS test for `delegations` |
| C12 | A Party's page lists its Cases across the Projects the reader sees | list test with an invisible Project; EXPLAIN test |
| C13 | One Audit package covers several Cases deterministically, readable by its requester and read-all holders | determinism over two Cases; policy test; UUID scan |

## Must keep

- Evaluation never reads a model or a Check run; no item adds a model call.
- Reviews, approvals, waivers, and overrides stay with people: `override-veto` is tier 4, refused to non-persons by the engine; escalation and delegation only widen who may decide.
- Every deadline is flagged and never enforced, fact deadlines and escalations included.
- Every write is classified: commands `override-veto`, `reopen-case`, `claim-assignment` (as `reassign`), and `decide` with a Condition or on behalf; soft writes `delegate` and `revoke-delegation`; the escalation's repair and the package request change nothing on the record.
- The engine stays pure and the only place time rules live: deadlines, escalation, and delegations are decided by `now` inside it.
- The Audit package prints stored results.

## Size

Code lines, tests apart, against `tools/size-baseline.json`. A package fails when it grows past its baseline by more than the larger of 5 percent and 100 lines: engine 264, schemas 272, db 124, service 918, web 927.

| Package | engine (5271) | schemas (5445) | db (2477) | service (18359) | web (18534) | Total |
|---|---|---|---|---|---|---|
| C1 | +300 | +40 | 0 | +150 | +100 | ≈ 590 |
| C2a | +220 | +60 | 0 | +10 | +20 | ≈ 310 |
| C2b | +350 | +10 | 0 | 0 | 0 | ≈ 360 |
| C3 | +240 | +80 | +1 | +170 | +220 | ≈ 710 |
| C4 | +220 | +40 | 0 | +180 | +120 | ≈ 560 |
| C5 | +300 | +60 | +5 | +170 | +200 | ≈ 735 |
| C6 | +120 | +80 | +50 | +220 | +220 | ≈ 690 |
| C7a | 0 | +30 | +10 | +150 | +150 | ≈ 340 |
| C7b | 0 | +40 | +20 | +300 | +80 | ≈ 440 |

The engine grows about 1,750 lines (+33%). Each package records its counts with `--update <package> "<reason>"` as it lands, so the next is measured from it; at these figures C1, C2b, and C5 exceed the engine's allowance on their own and say so in their commits, and no other package exceeds any allowance.

## Risks

1. C4 changes how a Case ends. Under the transition rule a Case never reopened ends exactly as today, which a test over every existing fixture asserts; the three service readers of the end are named and tested; Stryker covers the new branch.
2. C1 makes a deadline depend on facts and who may decide depend on time. A fact change already reaches every open Case of the Record (`records/index.ts:612-629`), and the moved deadline is recorded there; escalation's rows wait for the job, but the engine's evaluation and `decide` do not, so a worker outage delays lists and notices, as today.
3. No item takes two Case row locks; the multi-Case package reads each Case in its own transaction, in id order.
4. A delegation could open a self-approval route; separation of duties over both Actors is in the spec before C6.
5. The reference index under RLS may go unused if the expression is not leakproof; C7a's EXPLAIN test decides, and the fallback is a stored reverse table.
6. `loadCase` resolves eligibility with today's grants (`load-state.ts:150-159`), so an as-of read shows today's Roles; delegations and escalation, decided by `now` in the engine, do not add to that.
7. The roadmap lists offices in Phase 2; C0 says they wait for their own plan.

## Answered

The owner answered on 2026-10-09; `DECISIONS.md` records the reasons.

1. Does a deadline that moves with its fact belong on the timeline? Yes.
   The re-evaluation records it with "Budget review is now due on 30 September 2026, not 31 August 2026."
2. Must `reopen-case` name what it reopens? No.
   A Case ends only when a command makes a final Milestone reached, and work after a reopening uses the commands that exist.
3. Which Phase 2 template comes first? Subrecipient monitoring under 2 CFR 200 ([Subrecipient monitoring plan](subrecipient-monitoring-plan.md)).
   Subcontract and vendor approval and 8(a) compliance follow; offices come forward only if it needs a decision per office.

## Left

Each item with what brings it forward:

- Offices and office authority, `eachOffice`, and the `offices` and `table` assignment policies get their own plan once a template needs concurrence by office and the owner settles how a definition names a Party (recommended: `external_id`, with a blocking `ambiguous-reference`).
- A Case citing another Case's Decisions as Evidence, and `reference` and fact Evidence kinds, come once the owner decides whether a later supersession of the cited Decision touches the citing Case (recommended: marks it stale only, with a snapshot and a fan-out like `check-source-versions`) and a template needs them.
- File inclusion (`include_file_content`), in one-Case and multi-Case packages, comes once a reader must hold the bytes without access to the document source, with a size limit for the zip.
- The `partyAttribute` policy comes with External Participants ([External Participants plan](external-participants-plan.md)); `request-evidence` after it.
- Relationships between Parties stay in Phase 3; today an Object with two `record_reference` Attributes holds one.
- A second level of escalation comes once a template names two.
- A time zone per Organization for fact deadlines comes once a customer's deadlines must fall at local midnight; `timestamp` facts once a deadline counts from an instant.
- The rule-table editor comes with the first customer that changes a row of a shipped template's table ([Subrecipient monitoring plan](subrecipient-monitoring-plan.md), Left).
- Packages across Projects come once a reader holds read-all in several Projects and asks for one.
- Conditions on the emailed page beyond the text field come once an owner provides a Condition by email.
- `casesNaming` as a union of its three parts, so `cases` is read by index, comes once a Party's Cases are slow.
- The Party filter's list pages once an Organization holds hundreds of Parties.
- The web adds a form response toward a Requirement once a template asks for one; until then the API adds it.
- A deadline on a Condition ("before occupation") comes once a template times one; until then its owner is never told it is overdue and escalation cannot reach it.
- Telling the owner when their Condition is withdrawn comes once an owner asks; today its Assignment is cancelled with no notice, as for any withdrawal.
