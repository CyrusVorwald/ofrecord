# Backlog

What the shipped plans left, in one ranked list, so a plan's Left section points here and an item lives in one place. Each row names the plan that left it and what brings it forward. The six plans shipped by 2026-10-13 were folded into the specifications and `DECISIONS.md` and deleted ([DECISIONS.md](../DECISIONS.md), "The six shipped plans folded away, owner asked 2026-10-13"), so their rows name them without a link, and Assisted submission's link its specification. Phase capabilities with no plan yet stay on the [roadmap](roadmap.md). Sizes are code lines, tests apart: S under 100, M 100 to 400, L over 400, or the estimate where one was made; "not sized" where none was.

## Ranked

| # | Item | Plan | What brings it forward | Size |
|---|---|---|---|---|
| 1 | The live FAC adapter, `adapters/audit-filings`, with the profile loader's builder: the port's suite against recorded replies a local fake serves, since CI has no network; the key sent as `X-Api-Key` and never in a message; an unlisted host refusing to start; one live call by hand before SaaS selects it. A profile selecting `fac` refuses to start today | Public records | SaaS selecting it with the first customer's Project | about 250 |
| 2 | The single audit watch's setting in the web app: a "Single audits" section in a Project's settings with the watch on or off, its Process, and "Start a case for each fiscal year", and a palette entry; the demo seed enables it through the service | Public records | the first customer's Project, after the live FAC adapter | about 150 |
| 3 | API versioning's first cut: unknown input fields refused, the version header and its echo, `since`, open enums, `get-meta`, the breaking-change check (ADR 0011) | [Roadmap](roadmap.md), Phase 2 | the public API, before it ships | about 400 |
| 4 | A Case citing another Case's Decisions, with `reference` and fact Evidence: a Condition reaching another Case, a Subaward reading its subrecipient's latest Audit year, and the FAC report as `reference` Evidence wait on it | Core depth, Subrecipient monitoring, Public records | the owner deciding what a later supersession of the cited Decision does to the citing Case (recommended: marks it stale only, OPEN_QUESTIONS 25), and the first customer's binder asking | about 900 |
| 5 | A Requirement's opening day (`opensFrom` beside `deadlineFrom`), so a quarterly ask is asked and its link minted when its quarter opens; until then later quarters' links live 30 days and the expired page offers a new one | Subrecipient monitoring, External Participants | a customer's subrecipient finding an expired link | about 200 |
| 6 | A deadline on a Condition, told overdue and reached by escalation, and an escalation on a Condition's provision when its Party has no one invited | Core depth, Subrecipient monitoring | the first customer asking for the corrective action timetable to be told overdue, or a template timing a Condition | about 250 |
| 7 | The portal: a session by emailed one-time code, a list of open asks, and reviews by participants behind its sign-in | External Participants | primes pushing a portal onto subrecipients | about 1,500 |
| 8 | `request-evidence` | Core depth, External Participants | a reviewer asking a participant for one document outside a Return | about 300 |
| 9 | Offices and office authority, `eachOffice`, and the `offices` and `table` assignment policies | Core depth | a template needing concurrence by office, and the owner settling how a definition names a Party (recommended: `external_id`, with a blocking `ambiguous-reference`) | about 1,000 |
| 10 | Shares and the Organization tree: Shares to participants and Organizations, backfilled from Assignments; ownership and monitoring edges | External Participants, [Roadmap](roadmap.md), Phase 2 | a monitoring parent or an outside Organization needing a Case's view | about 2,000 |
| 11 | The rule-table editor; until then a customer changes a row through `save-process-version` by API | Core depth, Subrecipient monitoring | the first customer that changes a row of a shipped table | about 500 |
| 12 | A Requirement that recurs per period | Subrecipient monitoring | a template needing monthly reports or a multi-year subaward | about 400 |
| 13 | Bounces: the email port reads a provider's bounce events, drops the notice, and tells the people the ask belongs to (`DECISIONS.md`, "No bounce path yet") | External Participants, [Roadmap](roadmap.md), Phase 2 | the first participant whose address no longer works | M |
| 14 | Disable's confirmation with counts, through a dry run | External Participants | a Party with several people, and the Grants manager asking | S |
| 15 | SSO: the OIDC adapter against a real identity provider, provisioning from claims, held from Phase 1 | Phase 1 | the first customer with its own identity provider | M |
| 16 | SAM.gov exclusions as an `exclusions` port setting a raw fact the Exclusion check reads, with the company's own SAM registration | Public records | v1.5's screening at onboarding | M |
| 17 | The agreement, risk memo, SAM record, and notice Checks | Subrecipient monitoring | the template's evaluation set, before any Check is raised past `advise` | M |
| 18 | A template's newer version offered to a Project that enabled an earlier one; until then a release note tells an Organization that enabled Subaward monitoring before 11 October 2026 that its Process keeps the liaison's reports until it saves a new version | External Participants | the next template release | M |
| 19 | An Organization contact address for Reply-To, in place of the inviting Member's | External Participants | an inviting Member leaving | S |
| 20 | A Party with two people named once ("Dana Reyes and Theo Marsh of Ferncliff Housing Alliance") | External Participants | a Party inviting two people | S |
| 21 | An escalation to a Party | External Participants | a template escalating to the subrecipient | S |
| 22 | A consultant serving two Parties | External Participants | a customer's consultant | M |
| 23 | A tribe sending its single audit package directly, as a second submission | External Participants | a tribal subrecipient | S |
| 24 | `org.participants.manage`, apart from `org.members.manage` | External Participants | an Organization separating the two | S |
| 25 | A Requirement-scoped comment thread a participant reads | External Participants | a participant needing to ask a question | M |
| 26 | Themed participant pages, per Organization | External Participants | the portal | M |
| 27 | A reply to a notice reaching the Case | External Participants | Case mailboxes ([Roadmap](roadmap.md), Phase 2) | L |
| 28 | A subaward amendment that re-runs the agreement and its approval | Subrecipient monitoring | the first customer's modification | M |
| 29 | "Whichever is earlier" deadlines and the next business day (200.512(a)(1)), with a Federal holiday calendar | Subrecipient monitoring | a customer's auditor testing the day | M |
| 30 | A dated pre-2024 Policy version, and a Policy version chosen by the award's date rather than the decision's | Subrecipient monitoring | a customer auditing older Federal awards | S |
| 31 | Views in a template, and an Attribute filter on `list-cases` | Subrecipient monitoring | the fiscal-year package asked for by filter | M |
| 32 | File inclusion (`include_file_content`) in one-Case and multi-Case packages, with a size limit for the zip | Core depth | a reader holding the bytes without access to the document source | M |
| 33 | Packages across Projects, and packages of more than 100 Cases | Core depth | a reader with read-all in several Projects asking for one | M |
| 34 | A second level of escalation | Core depth | a template naming two | S |
| 35 | A time zone per Organization for fact deadlines; `timestamp` facts | Core depth | deadlines that must fall at local midnight, or count from an instant | M |
| 36 | Conditions on the emailed page beyond the text field | Core depth | an owner providing a Condition by email | S |
| 37 | Telling the owner when their Condition is withdrawn; today its Assignment is cancelled with no notice | Core depth | an owner asking | S |
| 38 | The web adding a form response toward a Requirement; the API adds it today | Core depth | a template asking for one | S |
| 39 | `casesNaming` as a union of its three parts, so `cases` is read by index | Core depth | a Party's Cases reading slowly | S |
| 40 | The Party filter's list paging | Core depth | an Organization holding hundreds of Parties | S |
| 41 | A tool turning the FAC's bulk download into the `file` adapter's JSON | Public records | a boundary customer | S |
| 42 | One bulk FAC read per deployment | Public records | per-Party calls nearing the key's limit | S |
| 43 | Matching our own subawards by `passthrough_id` | Public records | the Subaward recording its number | S |
| 44 | `additional_ueis` and several UEIs per Party | Public records | a subrecipient filing under two | S |
| 45 | A "last read" line in Settings for the watch | Public records | a customer asking whether the watch ran | S |
| 46 | Other registries (USAspending, state registries) as ports | Public records | a template needing one | M |
| 47 | `jev` selected in SaaS | [Assisted submission](assisted-submission.md) | its hosting region and retention in writing | S |
| 48 | A guard so two API processes with different profiles record one ceiling | [Assisted submission](assisted-submission.md) | a second API process | S |
| 49 | An as-of control on the process page | [Assisted submission](assisted-submission.md) | a reader asking for history | S |
| 50 | Per-version process health on the page | [Assisted submission](assisted-submission.md) | two versions running at once | S |
| 51 | A cache for a Check's track record | [Assisted submission](assisted-submission.md) | a Process with more scored runs than one scan reads cheaply | S |
| 52 | `list-unread-cases` driven from the comments newer than the reader's markers | Phase 1 | a reader following thousands of cases | M |
| 53 | Re-projection in batches | Phase 1 | a grant change touching thousands of open cases | M |
| 54 | Module boundaries inside `packages/service` | Phase 1 | a second team or an extracted worker | L |
| 55 | A preview of what a record change does to each open case about it (`afterRecordChange` dry-run per case); the record's page lists those cases beside Save today | Phase 1 | a reader of the engine across cases | M |
| 56 | A read-only diagram of a version and of a case's path (xyflow with elkjs) | Phase 1 | a reader the sentences do not serve; it adds two runtime imports | M |
| 57 | A sample case run through a draft (`simulate-process`) | Phase 1 | an author needing more than the report; it needs a form for the sample's values | M |
| 58 | Gaps in the web's objects, records, forms, and policies: an attribute's default, archiving and renaming each of them, restoring an archived attribute, reordering attributes, comparing versions | Phase 1 | a customer asking for each | M |
| 59 | A Form outside the intake that sets facts, and `set-fact` in the web; until then the risk factors are intake fields, and reassessment edits them on the record page, which records the change on the Case | Subrecipient monitoring | a template setting a fact after intake | not sized |
| 60 | A Check comparing a choice or text with a fact, and a document type's Check reading a document of a second type; until then yes-or-no Checks read the document and the fact, and reference numbers are checked by form | Subrecipient monitoring | a Check a yes-or-no question cannot ask | not sized |
| 61 | A list of a Project's Audit packages; today a package of several shows only where it was asked for | Core depth | people asking for one | S |
| 62 | Partitioning and archival of the case history. It is append-only and kept until an administrator sets a shorter period ([Security](security.md), Retention), so it grows without bound | [ADR 0001](adr/0001-dual-sources-of-truth.md) | a deployment whose case history slows a Case's reads, its backups, or its migrations | not sized |
| 63 | The integrations' rows in [Security](security.md), Threats specific to this product, each added with its layer: an App decides a review or approval; a forged chat click; a replayed click; a webhook to a private address; an unsigned inbound event; a partner bundle reaching the page | [ADR 0018](adr/0018-integrations-and-the-extension-platform.md) | each integration layer's package ([Roadmap](roadmap.md), Integrations in build order) | not sized |
| 64 | The chat port in [Deployment profiles](deployment-profiles.md): the profile's chat adapter per platform and its Microsoft cloud (commercial, GCC, GCC High, or DoD) in Ports and adapters, and each cloud's hosts in Allowed services; the Slack adapter on `fetch`, or `@slack/web-api` if its tree is acceptable, with OfRecord's own check of Slack's request signature (an HMAC over the timestamp and the body, compared in constant time); the Teams adapter on Microsoft's Teams SDK client, checking each incoming token against its cloud's signing keys, issuer, and audience; the port's contract suite in `packages/ports/src/testing`, which every chat adapter runs under `pnpm adapter-contracts` (signed fixtures in, typed interactions out; a card in, a payload the platform's schema accepts); and the per-install Teams package in the Deployment kit (the manifest, the Azure Government bot registration runbook, and the setup policy) | [ADR 0018](adr/0018-integrations-and-the-extension-platform.md) | Teams approvals, then Slack's ([Roadmap](roadmap.md), Phase 2) | not sized |
| 65 | The integrations' lines in the [Audit package](audit-package.md): a chat Decision's identity basis beside its channel in Decisions, as `email` is printed, and a Case's `external_ref` with its link | [ADR 0018](adr/0018-integrations-and-the-extension-platform.md) | Teams approvals, and `external_ref` on `start-case` ([Roadmap](roadmap.md), Phase 2) | not sized |
| 66 | Whether the private app platform's WebAssembly runtime and remote-rendering library are imported or built, decided under [ADR 0007](adr/0007-dependency-doctrine.md)'s four reasons | [ADR 0018](adr/0018-integrations-and-the-extension-platform.md) | the private app platform ([Roadmap](roadmap.md), Later) | not sized |
| 67 | The integration tables in the [Data model](data-model.md), each with `organization_id`, a row-level policy, and its test: `apps`, `installations`, and the App Actor kind; `chat_identities` (platform, tenant or workspace, platform user, Actor, how it was established, revocation) and the stored copies of each approval card; the columns of `webhooks` and `webhook_deliveries`; Case callbacks; and `external_ref` on Cases | [ADR 0018](adr/0018-integrations-and-the-extension-platform.md) | each integration layer's package ([Roadmap](roadmap.md), Integrations in build order) | not sized |

Relationships between Parties stay in Phase 3 ([Roadmap](roadmap.md)); the single audit watch's setting becomes the first Automation when Automations come ([ADR 0011](adr/0011-integrations-and-the-api.md), Alternatives considered).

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

Acceptance rows of the shipped plans whose test does not prove all of the row, recorded on 2026-10-12, each named by what it asserts.

| Row | What is missing |
|---|---|
| Subrecipient monitoring: the single audit is due 9 months after the fiscal year end, flagged, and escalated after 30 days with one notice | a notice snapshot of the single audit's escalation; `assigned-escalated.txt` is a purchase request's |
| Subrecipient monitoring: a package per subrecipient and one per fiscal year generate deterministically | a package filtered by a Party generated twice and compared; `audit-package/several.test.ts` generates a filtered package once |
| External Participants: the isolation proofs, a disabled participant's link answering 410 among them ([Security](security.md), Magic link replay or forwarding) | GET 410 and POST 410 on a participant's link after Disable, over HTTP; `participants.test.ts` proves the links revoked in the service only |
| Public records: every audit filings adapter meets the port | the suite on `fac`, which waits on the live FAC adapter (Ranked, row 1) |
