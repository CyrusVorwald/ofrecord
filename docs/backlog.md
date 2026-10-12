# Backlog

What the shipped plans left, in one ranked list, so a plan's Left section points here and an item lives in one place. Each row names the plan that left it and what brings it forward. Phase capabilities with no plan yet stay on the [roadmap](roadmap.md). Sizes are code lines, tests apart: S under 100, M 100 to 400, L over 400, or the estimate where one was made.

## Ranked

| # | Item | Plan | What brings it forward | Size |
|---|---|---|---|---|
| 1 | The live FAC adapter (`adapters/audit-filings`, P4); a profile selecting `fac` refuses to start today | [Public records](public-records-plan.md) | SaaS selecting it with the first customer's Project | about 250 |
| 2 | The single audit watch's setting in the web app (P5); the demo seed enables it through the service | [Public records](public-records-plan.md) | the first customer's Project, after P4 | about 150 |
| 3 | API versioning's first cut: unknown input fields refused, the version header and its echo, `since`, open enums, `get-meta`, the breaking-change check (ADR 0019) | [Roadmap](roadmap.md), Phase 2 | the public API, before it ships | about 400 |
| 4 | A Case citing another Case's Decisions, with `reference` and fact Evidence: a Condition reaching another Case, a Subaward reading its subrecipient's latest Audit year, and the FAC report as `reference` Evidence wait on it | [Core depth](core-depth-plan.md), [Subrecipient monitoring](subrecipient-monitoring-plan.md), [Public records](public-records-plan.md) | the owner deciding what a later supersession of the cited Decision does to the citing Case (recommended: marks it stale only, OPEN_QUESTIONS 25), and the first customer's binder asking | about 900 |
| 5 | A Requirement's opening day (`opensFrom` beside `deadlineFrom`), so a quarterly ask is asked and its link minted when its quarter opens; until then later quarters' links live 30 days and the expired page offers a new one | [Subrecipient monitoring](subrecipient-monitoring-plan.md), [External Participants](external-participants-plan.md) | a customer's subrecipient finding an expired link | about 200 |
| 6 | A deadline on a Condition, told overdue and reached by escalation, and an escalation on a Condition's provision when its Party has no one invited | [Core depth](core-depth-plan.md), [Subrecipient monitoring](subrecipient-monitoring-plan.md) | the first customer asking for the corrective action timetable to be told overdue, or a template timing a Condition | about 250 |
| 7 | The portal: a session by emailed one-time code, a list of open asks, and reviews by participants behind its sign-in | [External Participants](external-participants-plan.md) | primes pushing a portal onto subrecipients | about 1,500 |
| 8 | `request-evidence` | [Core depth](core-depth-plan.md), [External Participants](external-participants-plan.md) | a reviewer asking a participant for one document outside a Return | about 300 |
| 9 | Offices and office authority, `eachOffice`, and the `offices` and `table` assignment policies | [Core depth](core-depth-plan.md) | a template needing concurrence by office, and the owner settling how a definition names a Party (recommended: `external_id`, with a blocking `ambiguous-reference`) | about 1,000 |
| 10 | Shares and the Organization tree: Shares to participants and Organizations, backfilled from Assignments; ownership and monitoring edges | [External Participants](external-participants-plan.md), [Roadmap](roadmap.md), Phase 2 | a monitoring parent or an outside Organization needing a Case's view | about 2,000 |
| 11 | The rule-table editor; until then a customer changes a row through `save-process-version` by API | [Core depth](core-depth-plan.md), [Subrecipient monitoring](subrecipient-monitoring-plan.md) | the first customer that changes a row of a shipped table | about 500 |
| 12 | A Requirement that recurs per period | [Subrecipient monitoring](subrecipient-monitoring-plan.md) | a template needing monthly reports or a multi-year subaward | about 400 |
| 13 | Bounces: the email port reads a provider's bounce events, drops the notice, and tells the people the ask belongs to (`DECISIONS.md`, "No bounce path yet") | [External Participants](external-participants-plan.md), [Roadmap](roadmap.md), Phase 2 | the first participant whose address no longer works | M |
| 14 | Disable's confirmation with counts, through a dry run | [External Participants](external-participants-plan.md) | a Party with several people, and the Grants manager asking | S |
| 15 | SSO: the OIDC adapter against a real identity provider, provisioning from claims (package 13, held) | [Phase 1](phase-1-plan.md) | the first customer with its own identity provider | M |
| 16 | SAM.gov exclusions as an `exclusions` port setting a raw fact the Exclusion check reads, with the company's own SAM registration | [Public records](public-records-plan.md) | v1.5's screening at onboarding | M |
| 17 | The agreement, risk memo, SAM record, and notice Checks | [Subrecipient monitoring](subrecipient-monitoring-plan.md) | the template's evaluation set, before any Check is raised past `advise` | M |
| 18 | A template's newer version offered to a Project that enabled an earlier one; until then a release note tells an Organization that enabled Subaward monitoring before EP3 that its Process keeps the liaison's reports until it saves a new version | [External Participants](external-participants-plan.md) | the next template release | M |
| 19 | An Organization contact address for Reply-To, in place of the inviting Member's | [External Participants](external-participants-plan.md) | an inviting Member leaving | S |
| 20 | A Party with two people named once ("Dana Reyes and Theo Marsh of Ferncliff Housing Alliance") | [External Participants](external-participants-plan.md) | a Party inviting two people | S |
| 21 | An escalation to a Party | [External Participants](external-participants-plan.md) | a template escalating to the subrecipient | S |
| 22 | A consultant serving two Parties | [External Participants](external-participants-plan.md) | a customer's consultant | M |
| 23 | A tribe sending its single audit package directly, as a second submission | [External Participants](external-participants-plan.md) | a tribal subrecipient | S |
| 24 | `org.participants.manage`, apart from `org.members.manage` | [External Participants](external-participants-plan.md) | an Organization separating the two | S |
| 25 | A Requirement-scoped comment thread a participant reads | [External Participants](external-participants-plan.md) | a participant needing to ask a question | M |
| 26 | Themed participant pages, per Organization | [External Participants](external-participants-plan.md) | the portal | M |
| 27 | A reply to a notice reaching the Case | [External Participants](external-participants-plan.md) | Case mailboxes ([Roadmap](roadmap.md), Phase 2) | L |
| 28 | A subaward amendment that re-runs the agreement and its approval | [Subrecipient monitoring](subrecipient-monitoring-plan.md) | the first customer's modification | M |
| 29 | "Whichever is earlier" deadlines and the next business day (200.512(a)(1)), with a Federal holiday calendar | [Subrecipient monitoring](subrecipient-monitoring-plan.md) | a customer's auditor testing the day | M |
| 30 | A dated pre-2024 Policy version | [Subrecipient monitoring](subrecipient-monitoring-plan.md) | a customer auditing older Federal awards | S |
| 31 | Views in a template, and an Attribute filter on `list-cases` | [Subrecipient monitoring](subrecipient-monitoring-plan.md) | the fiscal-year package asked for by filter | M |
| 32 | File inclusion (`include_file_content`) in one-Case and multi-Case packages, with a size limit for the zip | [Core depth](core-depth-plan.md) | a reader holding the bytes without access to the document source | M |
| 33 | Packages across Projects | [Core depth](core-depth-plan.md) | a reader with read-all in several Projects asking for one | M |
| 34 | A second level of escalation | [Core depth](core-depth-plan.md) | a template naming two | S |
| 35 | A time zone per Organization for fact deadlines; `timestamp` facts | [Core depth](core-depth-plan.md) | deadlines that must fall at local midnight, or count from an instant | M |
| 36 | Conditions on the emailed page beyond the text field | [Core depth](core-depth-plan.md) | an owner providing a Condition by email | S |
| 37 | Telling the owner when their Condition is withdrawn; today its Assignment is cancelled with no notice | [Core depth](core-depth-plan.md) | an owner asking | S |
| 38 | The web adding a form response toward a Requirement; the API adds it today | [Core depth](core-depth-plan.md) | a template asking for one | S |
| 39 | `casesNaming` as a union of its three parts, so `cases` is read by index | [Core depth](core-depth-plan.md) | a Party's Cases reading slowly | S |
| 40 | The Party filter's list paging | [Core depth](core-depth-plan.md) | an Organization holding hundreds of Parties | S |
| 41 | A tool turning the FAC's bulk download into the `file` adapter's JSON | [Public records](public-records-plan.md) | a boundary customer | S |
| 42 | One bulk FAC read per deployment | [Public records](public-records-plan.md) | per-Party calls nearing the key's limit | S |
| 43 | Matching our own subawards by `passthrough_id` | [Public records](public-records-plan.md) | the Subaward recording its number | S |
| 44 | `additional_ueis` and several UEIs per Party | [Public records](public-records-plan.md) | a subrecipient filing under two | S |
| 45 | A "last read" line in Settings for the watch | [Public records](public-records-plan.md) | a customer asking whether the watch ran | S |
| 46 | Other registries (USAspending, state registries) as ports | [Public records](public-records-plan.md) | a template needing one | M |
| 47 | `jev` selected in SaaS | [Assisted submission](assisted-submission-plan.md) | its hosting region and retention in writing | S |
| 48 | A guard so two API processes with different profiles record one ceiling | [Assisted submission](assisted-submission-plan.md) | a second API process | S |
| 49 | An as-of control on the process page | [Assisted submission](assisted-submission-plan.md) | a reader asking for history | S |
| 50 | Per-version process health on the page | [Assisted submission](assisted-submission-plan.md) | two versions running at once | S |
| 51 | A cache for a Check's track record | [Assisted submission](assisted-submission-plan.md) | a Process with more scored runs than one scan reads cheaply | S |
| 52 | `list-unread-cases` driven from the comments newer than the reader's markers | [Phase 1](phase-1-plan.md) | a reader following thousands of cases | M |
| 53 | Re-projection in batches | [Phase 1](phase-1-plan.md) | a grant change touching thousands of open cases | M |
| 54 | Module boundaries inside `packages/service` | [Phase 1](phase-1-plan.md) | a second team or an extracted worker | L |
| 55 | A preview of what a record change does to each open case about it (`afterRecordChange` dry-run per case); the record's page lists those cases beside Save today | [Phase 1](phase-1-plan.md), package 11 | a reader of the engine across cases | M |
| 56 | A read-only diagram of a version and of a case's path (xyflow with elkjs) | [Phase 1](phase-1-plan.md), package 10 | a reader the sentences do not serve; it adds two runtime imports | M |
| 57 | A sample case run through a draft (`simulate-process`) | [Phase 1](phase-1-plan.md), package 10 | an author needing more than the report; it needs a form for the sample's values | M |
| 58 | Package 11's web gaps: an attribute's default, archiving and renaming objects, records, forms, and policies, restoring an archived attribute, reordering attributes, comparing versions | [Phase 1](phase-1-plan.md), package 11 | a customer asking for each | M |

Relationships between Parties stay in Phase 3 ([Roadmap](roadmap.md)); the public records setting becomes the first Automation when Automations come.

## Code items

Each confirmed in the code on 2026-10-12, for the pass that owns the file.

| Item | Where | What to do |
|---|---|---|
| The client names an Actor it has not read "Unknown"; the engine's fallback is "someone" | `apps/web/src/components/actor-name.tsx`, `assignment-list.tsx`, `case/comment-feed.tsx`, `settings/delegations.tsx`, `lib/owner.ts` | one wording, the engine's; the next web pass |
| The evidence list's "Replaced" tag sits beside the engine's "The quote was replaced by a newer version." | `apps/web/src/components/case/evidence-list.tsx`, `requirement-detail.tsx` | show the engine's sentence alone; the next web pass |
| `mcp_tier4_enabled` is parsed from the profile and carried in the service's defaults, and nothing reads it | `apps/api/src/profile-file.ts`, `packages/service/src/registry/definition.ts` | read by MCP when it ships (the specs mark it Phase 2) |
| The engine refuses a non-person's `override-veto` (`not-a-person`) but not a non-person's `waive-requirement`; the API's 403 covers both from outside | `packages/engine/src/evaluate/actions.ts`, `packages/schemas/src/contracts/commands.ts` | the same person check on both, in the engine |
| No unique index holds one open Assignment per Requirement, assignee, and Role | `packages/db/src/schema/case-state.ts` | a partial unique index where `status = 'open'` |
| A migration does not add a Requirement that was discretionary in the running version and is not in the new one (pass E's survivor at `lifecycle.ts:144`) | `packages/engine/src/commands/lifecycle.ts` | the owner decides whether migration adds it |

## Test debt

Acceptance rows whose test does not prove all of the row, recorded on 2026-10-12.

| Row | What is missing |
|---|---|
| [Subrecipient monitoring](subrecipient-monitoring-plan.md) A5 | a notice snapshot of the single audit's escalation; `assigned-escalated.txt` is a purchase request's |
| [Subrecipient monitoring](subrecipient-monitoring-plan.md) A11 | a package filtered by a Party generated twice and compared; `audit-package/several.test.ts` generates a filtered package once |
| [External Participants](external-participants-plan.md) acceptance 2 | GET 410 and POST 410 on a participant's link after Disable, over HTTP; `participants.test.ts` proves the links revoked in the service only |
| [Public records](public-records-plan.md) R1 | the suite on `fac`, which waits on P4 |
