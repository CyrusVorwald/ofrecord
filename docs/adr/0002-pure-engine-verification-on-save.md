# ADR 0002 — Workflow engine as a pure package with verification-on-save

**Status:** Accepted

## Context

Process definitions support parallel branches, joins, conditional branches, and loops, and the product must prove properties about them: every Case can finish, mandatory Steps cannot be bypassed, no dead outcomes. The formalism must never leak to users. The same checks must run in the editor, in `check-process`, and in `draft-process`.

## Decision

The engine is a pure TypeScript package with no I/O and no runtime dependency other than zod. It exposes the user-facing definition type, the compiler to a workflow net, firing, and `verify()`.

- Verification runs on every save; a version with blocking findings is not persisted. The stored version carries its report.
- Verification is explicit-state exploration of the reachability graph with a state cap, requiring a safe net, checking soundness, dead transitions, and mandatory-Step bypass.
- Findings surface only as plain-language sentences with a level. Engine vocabulary appears in code and internal storage, never in API responses, UI strings, or user documentation.

## Alternatives considered

- **BPM engine (Camunda, Flowable)** — rejected: a JVM service in every boundary image, BPMN vocabulary in the UI, and verification-on-save is not a first-class operation.
- **Durable-execution frameworks (Temporal)** — rejected: they orchestrate code; they do not verify user-authored definitions.
- **External model checkers (LoLA, Woflan)** — rejected: native binaries in hardened images and output in formal vocabulary.
- **Statechart libraries** — rejected: no native semantics for AND-splits and joins or soundness; the checks would be hand-built on a weaker formalism.
- **Graph reachability without concurrency** — rejected: loops and joins make a DAG check unable to detect stuck Cases or leftover work.

## Consequences

- One implementation serves the runtime, the editor, `check-process`, and `draft-process`, fully unit-testable.
- Explicit-state exploration is exponential in concurrent branching. The cap keeps verification interactive; the report states when it was hit, and positive findings are suppressed when it is. If real definitions exceed it, the follow-up is structural analysis under a superseding ADR.
- The team owns formal-methods code; correctness rests on the test suite.
- Separation-of-duties satisfiability is not verified structurally; it is enforced at runtime by guards. A definition can save cleanly yet contain an unsatisfiable duty separation that surfaces only when a live Case reaches it.
