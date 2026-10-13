# ADR 0002: The case engine: obligations, commands with a preview, verification on save

**Status:** Accepted 2026-10-09. Restructured 2026-10-13: absorbs the fixed rule (owner approved 2026-10-11) and both exceptions to the impact policy, a fixed rule's Decision and an Agent's own; for process, "state is truth" gives way to [ADR 0001](0001-dual-sources-of-truth.md); the list of blocking findings moved to the [process definition](../process-definition.md).

## Context

A Case is a matter that evolves: documents change after approval, an office joins midway, a reviewer concurs with conditions, a Requirement is waived under authority. The engine must answer what obligations remain and who may discharge them, explain every state, and let the same evaluation drive worklists, authorization, progress, and completion. Definitions must be checked for defects before they run. Engine vocabulary must never reach users ([glossary](../glossary.md), Words that never appear on a user-facing surface).

Ramp and Brex approve a purchase within policy by a rule: "Amount under 500 USD and Vendor on the approved list". The owner decided (2026-10-11) that a deterministic rule may likewise satisfy a Requirement by itself where the Process definition says so, and chose this record to specify it (2026-10-13), since it changes what this record owns: how a Requirement is satisfied, the impact policy, and separation of duties. An Agent OfRecord runs may also decide by itself, within what [ADR 0017](0017-people-and-agents-decide.md) allows. Neither a rule's Decision nor an Agent's own Decision holds a person's judgement.

## Decision

### 1. A pure package

The engine is a pure TypeScript package with no I/O. Its only runtime dependency is `@ofrecord/schemas`, which brings zod, and `turbo boundaries` lets it import no other workspace package. It is reachable only through the service. It stays pure so it can leave the monolith: extraction is the answer [ADR 0004](0004-modular-monolith-on-postgres.md), Consequences, keeps if a component must scale on its own.

The application owns thresholds, applicability facts, eligibility mappings, and display names; the engine owns consistent execution and explanation. Display names arrive in the engine's inputs, and the engine words every sentence ([DECISIONS.md](../../DECISIONS.md), the entry on The engine renders every sentence and mints nothing). Templates are data.

### 2. The Requirement is the unit

The engine's unit is the Requirement, an obligation, not a task, with an applicability rule, dependencies, a satisfaction rule, an assignment policy, and an enforcement level. Stages group Requirements; Milestones are sets of them. Sequencing is a dependency between Requirements.

### 3. One evaluation explains every state

One evaluation function over facts, Evidence, Decisions, and Requirement changes returns each Requirement's status and explanation, the reached Milestones, and the actions available to an Actor. The same result drives worklists, authorization to act, progress, and completion. Every state is explainable: what blocks completion, why a Requirement applies, who may act and under which authority, and what a change would invalidate. What it reads and returns is the [case model](../case-model.md)'s, Evaluation.

### 4. Every change to a Case is a command with a preview

Every change to a Case is a command, and every command has a preview that returns the difference in evaluation before anything is written. Return, Reopen, Waiver, Override, and Requirement changes are commands with reasons, not graph edges or privileged edits. The commands are the [case model](../case-model.md)'s, Commands.

### 5. Decisions are immutable; the impact policy says whether one still counts

Decisions are immutable ([ADR 0001](0001-dual-sources-of-truth.md), section 4, enforces it by grants). Whether one still satisfies its Requirement is decided by evaluation under the impact policy ([case model](../case-model.md), Impact).

A fixed rule's Decision (section 7) and an Agent's own Decision, one no person confirmed ([ADR 0017](0017-people-and-agents-decide.md), sections 10 and 11), are not kept by the impact policy. A change to a fact the rule read, or to a fact or an Evidence Version the Agent read, supersedes the Decision and reopens the Requirement for people to decide, whatever the impact policy says, since it holds no person's judgement to keep. A Decision a person sent from an Agent's Draft is that person's, so the impact policy governs it as any other.

### 6. Separation of duties binds each decision when it is made

Separation of duties is enforced when each decision is made, under the Case row lock (section 9), not verified structurally. [ADR 0017](0017-people-and-agents-decide.md), section 12, adds who counts as a decider for an Agent, and section 7 says who counts for a fixed rule.

### 7. A fixed rule may satisfy a Requirement

A Requirement may be satisfied by a fixed rule (`satisfiedWhen`) only where the Process definition says so. A person writes and versions the rule as part of the Process version, and its verification report shows it (section 8). The System records the satisfying Decision as a command, under the Case row lock, with authority `rule`; section 5 says when that Decision reopens. The System judges nothing: it records what a rule a person wrote decides. No model and no permission rule are involved, and it is not an assistant act.

- **Its facts.** Each fact the rule reads must have come from a Form response bound to the Case as Evidence, and the Decision cites that Evidence. Otherwise the rule does not apply, and the people the assignment policy names are asked.
- **Its decider.** Separation of duties (section 6) counts the person who saved the Process version as the decider. Where it bars that person, the rule does not apply, and people are asked.
- **Its record.** The Decision names the rule, the Process version, and the person who saved it, and the Audit package prints the rule's text and the facts it read. The sentence and the reversible choices are [DECISIONS.md](../../DECISIONS.md)'s, the entry on A fixed rule may satisfy a Requirement where the Process says so; the schema is the [process definition](../process-definition.md)'s, Schema and Meaning, Fixed rules; what the package prints is the [Audit package](../audit-package.md)'s, PDF sections, Decisions.

### 8. Verification runs on every save

Verification runs on every save of a definition and refuses to persist one with blocking findings. The findings and their sentences are the [process definition](../process-definition.md)'s, Verification, and [product principles](../product-principles.md), principle 10, says how they read.

### 9. The execution core

- **Explicit per-Requirement state** for each Case (`case_requirements`). For process, the case history is the only truth ([ADR 0001](0001-dual-sources-of-truth.md), section 1); this state is a projection the service rebuilds from that history, and tests run the rebuild to prove the projection matches its source ([data model](../data-model.md), Projections).
- **One transaction per command** under the Case row lock.
- **Idempotent commands.**
- **Durable timers.** Deadlines and escalations fire as wake-up calls that read the current evaluation, never a stored status. They run on the job queue in Postgres ([ADR 0004](0004-modular-monolith-on-postgres.md), section 4).
- **An outbox.** External effects leave through it after commit, so a delivery failure never loses a Decision. The outbox is the events table, which [ADR 0012](0012-events-are-the-replication-log.md), section 1, also makes the change feed.

### 10. Built in house on bounded subsets of known models

The engine is built in house on the obligation model. The rule model is a bounded subset of DMN 1.5 (simple unary tests; rule tables with four hit policies), the plan model a bounded subset of CMMN 1.1 (stages, level-triggered dependencies, discretionary items), and the enforcement levels come from the Business Motivation Model. No notation, interchange format, or engine from those standards is adopted, and no conformance is claimed. The hit policies and how each pattern applies are the [process definition](../process-definition.md)'s, Meaning.

## Alternatives considered

- **A workflow net (Petri-net) engine with Steps compiled to transitions**, rejected: it answers "what comes next", not "what remains"; adding a reviewer, changing a document, or joining an office mid-Case become migrations rather than commands; loops and joins require soundness verification the obligation model does not need.
- **BPM engines (Camunda, Flowable)**, rejected: a JVM service in every boundary image, BPMN vocabulary in the UI, and predefined-sequence semantics for work whose activities unfold in response to circumstances.
- **Full case-management platforms (CMMN implementations)**, rejected: heavyweight, few maintained implementations, and the product needs a bounded subset with its own explanation layer.
- **Durable-execution frameworks (Temporal)**, rejected: they orchestrate code, not user-authored obligations.

## Consequences

- One implementation serves the runtime, the editor's live report, `check-process`, `explain-case`, and every preview.
- Verification is structural and fast; there is no exploration of a Case's state space to cap. The rule checks sweep a table's inputs, not a Case's states ([process definition](../process-definition.md), Verification; [DECISIONS.md](../../DECISIONS.md), the entry on The rule checks sweep a table's inputs once, and say a gap by its stretch).
- Because separation of duties is enforced only when a decision is made, a definition can save cleanly yet hold a duty separation that cannot be satisfied, which surfaces only on a live Case.
- A fixed rule needs no model and no permission rule, so it works in every profile, boundary installs included.
- The team owns the evaluation semantics; correctness rests on the fixture suite, including a fixture per verification finding and per command preview.
