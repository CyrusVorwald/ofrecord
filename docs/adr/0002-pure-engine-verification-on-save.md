# ADR 0002 — Case engine as a pure package: obligations evaluated, commands previewed, definitions verified on save

**Status:** Accepted

## Context

A Case is a matter that evolves: documents change after approval, an office joins midway, a reviewer concurs with conditions, a requirement is waived under authority. The engine must answer what obligations remain and who may discharge them, explain every state, and let the same evaluation drive worklists, authorization, progress, and completion. Definitions must be checked for defects before they run. Engine vocabulary must never reach users.

## Decision

The engine is a pure TypeScript package with no I/O and no runtime dependency other than zod. Its unit is the Requirement, an obligation with an applicability rule, dependencies, a satisfaction rule, an assignment policy, and an enforcement level. Stages group Requirements; Milestones are sets of them. Applicability and assignment may call shared rule tables. Every change to a Case is a command with a preview.

- One evaluation function over facts, Evidence, Decisions, and Requirement changes returns each Requirement's status and explanation, reached Milestones, and the actions available to an Actor. No surface computes these independently.
- Decisions are immutable and bind Actor, authority, the exact Evidence cited, Policy versions, rationale, and Conditions. Whether a Decision still satisfies its Requirement is a separate determination the evaluation makes from the impact policy and later commands.
- Sequencing is a dependency between Requirements. Return, reopen, waiver, override, and Requirement changes are commands with reasons, not graph edges or privileged edits.
- Verification runs on every save and refuses to persist a definition with blocking findings: dependency cycles, unsatisfiable rules, mandatory Requirements a final Milestone does not require, overlapping or conflicting table rules, unknown references, non-human judgement. Findings are plain-language sentences.
- Underneath, a small execution core: explicit per-Requirement state, one transaction per command under the Case row lock, idempotent commands, durable timers, an outbox for external effects. State is truth; history is evidence.

## Alternatives considered

- **A workflow net (Petri-net) engine with Steps compiled to transitions** — rejected: it answers "what comes next", not "what remains"; adding a reviewer, changing a document, or joining an office mid-Case become migrations rather than commands; loops and joins require soundness verification the obligation model does not need.
- **BPM engines (Camunda, Flowable)** — rejected: a JVM service in every boundary image, BPMN vocabulary in the UI, and predefined-sequence semantics for work whose activities unfold in response to circumstances.
- **Full case-management platforms (CMMN implementations)** — rejected: heavyweight, few maintained implementations, and the product needs a bounded subset with its own explanation layer.
- **Durable-execution frameworks (Temporal)** — rejected: they orchestrate code, not user-authored obligations.
- **Event sourcing the whole application** — rejected: state derived by replay makes `as_of` correctness a property of replay code, not of stored rows.

## Consequences

- One implementation serves the runtime, the editor's live report, `check-process`, `explain-case`, and every preview.
- Verification is structural and fast; there is no state-space exploration to cap.
- The application owns thresholds, applicability facts, eligibility mappings, and terminology; the engine owns consistent execution and explanation. Templates are data.
- The rule model is a bounded subset of DMN 1.5 (simple unary tests, four hit policies), the plan model a bounded subset of CMMN 1.1 (stages, dependencies as level-triggered entry criteria, discretionary items), and the enforcement levels come from the Business Motivation Model. No notation, interchange format, or engine from those standards is adopted, and no conformance is claimed.
- Separation-of-duties satisfiability is enforced at decision time, not verified structurally; a definition can save cleanly yet contain an unsatisfiable duty separation that surfaces only on a live Case.
- The team owns the evaluation semantics; correctness rests on the fixture suite, including a fixture per verification finding and per command preview.
