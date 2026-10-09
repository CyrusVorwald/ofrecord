# ADR 0010: A provider's refusal is stored under its own reason

**Status:** Accepted. Supersedes the refusal bullet of ADR 0009.

## Context

ADR 0009 made a provider's refusal terminal: the `claude` adapter answered every question of the call `unsupported`, so the run was stored as could not run with the reason `unsupported` and never retried. The M2 review found that this reads, in the run record and the figures, as a Check whose answer type the adapter cannot serve. A refusal drawn by planted text held a `require` submit, which is right, while the record said the Check was mis-authored, which is wrong, and the evaluation set could not count refusals apart from unsupported types.

## Decision

A refusal is the port error `refused`, never retried, as `invalid_input` is. The service stores the run as could not run with the reason `refused`, which joins the run record's reasons in the schema and the database. Everything else in ADR 0009's bullet stands: under `require` the submit is held as for any run that could not run, nothing is decided, and any other stop but `end_turn` stays `provider_error`.

## Alternatives considered

Keep `unsupported` and distinguish refusals by the adapter's declared types, as ADR 0009 implied. Every reader of the record would need the description of the adapter that ran, and the figures would still merge two causes.

## Consequences

Migration 0039 widens the reason check. The engine's sentences for a run that could not run are unchanged; the reason lives in the record. The evaluation set counts refusals by this reason.
