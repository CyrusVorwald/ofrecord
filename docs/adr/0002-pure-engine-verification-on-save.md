# ADR 0002 — Workflow engine as a pure package with verification-on-save

**Status:** Accepted, 2026-09-12

## Context

Process definitions must support parallel branches, joins, conditional branches, and loops, and the product must prove properties about them: every Case can finish, mandatory Steps cannot be bypassed, no dead outcomes. The formalism must never leak: no user-facing string may contain "Petri", "place", "transition", "token", or "marking". The same checks must run in the editor, in `check-process`, and in `draft-process`.

## Decision

The engine is a pure TypeScript package with zero runtime dependencies and no I/O — no database, no network, no filesystem. It exposes the user-facing `ProcessDefinition` type (Steps, outcomes, rules), the compiler from that definition to a workflow net together with its firing primitives, and `verify()`.

- Verification runs on every save. `save-process-version` refuses to persist a version with blocking findings; the stored version carries its verification report.
- Verification is explicit-state exploration of the net's reachability graph, bounded at 50,000 states and 4 tokens per place, checking: soundness (every reachable state can still complete; proper completion — no tokens left behind), dead transitions, and mandatory-Step bypass (remove the Step's transitions; if completion is still reachable, blocking finding).
- Findings surface **only** as plain-language sentences with a level (`ok` / `warning` / `blocking`), e.g. "A case can reach a final decision without passing 'Legal review', which is marked as required." The verification report is the only place formal properties surface, and it surfaces them as sentences.
- Engine vocabulary never reaches a user-facing surface. The `ProcessDefinition` type speaks in Steps and outcomes; net structures appear only in code and internal storage (a Case's stored marking), never in API responses, UI strings, or documentation.
- Because the package is pure, the engine can move to WASM or a sidecar unchanged if a deployment shape ever requires it.

## Alternatives considered

- **Adopt a BPM engine (Camunda, Flowable)** — rejected: a JVM service in every government boundary image, BPMN vocabulary that leaks into the UI, and verification-on-save is not their first-class operation.
- **Temporal / durable-execution frameworks** — rejected: they orchestrate code, they do not verify user-authored process definitions; the product's core artifact is the definition, not the execution.
- **External model checkers (LoLA, Woflan)** — rejected: native binaries in hardened boundary images and output in formal vocabulary, against a hard requirement of plain-language-only findings.
- **Statechart libraries (XState-style)** — rejected: no native semantics for arbitrary AND-splits/joins or workflow-net soundness; the checks would be hand-built anyway, on a weaker formalism.

## Consequences

- The approach (bounded exploration, plain-language findings, mandatory-bypass detection) is validated by a working prototype on branch `spike/pre-adr-prototype`; the production engine is a fresh implementation under this record.

- One implementation of the semantics serves the runtime, the editor's live report, `check-process`, and `draft-process`; it is fully unit-testable with no harness.
- Negative: explicit-state exploration is exponential in branching. The 50,000-state cap keeps verification interactive, and the report states when exploration was capped; the cap is adequate for human-scale definitions (roughly 200 Steps or fewer). If real definitions exceed it, the follow-up is structural analysis, recorded as a superseding ADR.
- Negative: the team owns formal-methods code; correctness rests on the ported test suite, not on a community.
- Negative: separation-of-duties satisfiability is not verified structurally, although it is specified as a verification-on-save property. It is enforced at runtime by guards; the structural check is a recorded deferral (DECISIONS.md, 2026-09-12), and until it ships a definition can save cleanly yet contain an unsatisfiable duty separation that only surfaces when a live Case hits it.
