# Public records plan

This plan reads one public registry, the Federal Audit Clearinghouse (FAC), for the subrecipients a Project already has Cases about, and lets the System start each subrecipient's next Audit year Case when its fiscal year ends. It adds one port, `audit-filings`, its contract suite, a `file` adapter in `adapters/local`, an adapter package with `fac`, ADR 0011, one table, one operation, and two job kinds. It serves the Single audit follow-up template ([Subrecipient monitoring plan](subrecipient-monitoring-plan.md), the gaps table's rows on public records and on a Case each fiscal year; Answered 2). SAM.gov exclusions wait for v1.5's screening at onboarding (Left). Packages are marked P.

Like the other specifications, this plan capitalizes the terms the glossary defines; every sentence quoted as the product's follows "How the product writes". "Source" is the glossary's word for where a Version's bytes came from, so this plan says "registry" for the FAC. Research is in [docs/research/subrecipient-monitoring.md](research/subrecipient-monitoring.md), Public sources and The registry.

## Patterns

- The feed is query-based change data capture: each run reads the registry's current answer for one Party, compares it with the Facts the Record holds, and writes only the difference, as an ordinary change on its own channel. It is not a read-through integration (Salesforce Connect's external objects, SAP's remote tables), which would make evaluation call a service outside the process, break as-of reads and the Audit package's stored results, and fail in every boundary (ADR 0002). The registries publish snapshots, not change streams, so the registry is polled and the snapshot diffed.
- The yearly start is a durable timer from a fact (the latest fiscal year end plus a year), as the deadlines of the core depth slice are; it reads no registry, so it works in every profile, and it is what makes a non-filer visible: the Case and its nine-month clock exist whether or not a filing ever appears (Principle 2; the strategy's C1, "so non-filers get chased").
- The schedule is a self-rescheduling chain per Organization, as `check-source-versions` is today: the setting that turns it on enqueues the first slot, network calls run outside any transaction, and a sweep that fails for good still schedules the next slot.
- A registry's value never overrules a person's: the job writes a Fact only when it is empty or was last written on the registry's own channel, the rule of a system of record that accepts a human correction and does not revert it.
- The System records and routes; people judge. The port never decides, and the job never sets a Fact that is a judgement (2 CFR 200.332(e)(4)).

## Starting points in the code

- Ports are interfaces in `packages/ports` (`index.ts:37-51`); every port refuses with a `PortError` code (`errors.ts:17-41`); `boundedFetch` refuses redirects and non-2xx, maps the deadline to `timeout`, and caps a body at 1 MB (`fetch.ts:4,33-53`).
- `pnpm adapter-contracts` maps a port type to its suite in a fixed table (`tools/adapter-contracts.ts:15-22`); suites live in `ports/src/testing`, outside the size count (`tools/size-report.ts:29-30`).
- The loader is the only adapter importer (`apps/api/src/profile.ts:1-21`); a provider adapter must be on the profile's allowed-service list (`profile-file.ts:116-118,147-160`), which today holds `model_decisions` only and matches on model and region, and takes its key through the KMS port (`profile.ts:150-151,159`); the Claude adapter declares its host beside its factory; `fixtureModel` reads `dev/model-answers.json` keyed by id (`profile.ts:166`). Profile shapes fix what a profile may select (`profile-file.ts:30-63`), one flat enum per port (`:105-107`).
- `check-source-versions` is the polling precedent: slot key, continuation, calls outside transactions, `onFailed` reschedules, `failure` raises (`service/src/documents/source-check.ts:25-38,63-69,124-140`); the chain is started by an import or a binding, since the worker can neither list Organizations nor enqueue on its own (`DECISIONS.md`, the job queue). Job kinds are listed in `jobs/kinds/index.ts:21-34`.
- `update-record` locks the Record, writes any value that differs (`records/values.ts:511`), refuses an archived Project (`records/index.ts:683`), and enqueues `reevaluate` per open Case (`records/index.ts:657-711`); a re-evaluation that moves a deadline is recorded (`docs/case-model.md`, Evaluation), and the Attribute history keeps each value with who set it and the channel (`docs/audit-package.md`, section 6).
- A job runs as its Organization's System Actor with every permission (`jobs/worker.ts:133-160`); its channel is `system` (`worker.ts:151`); channels are an enum in `schemas/src/history.ts:33-35` and `lists.ts:79`, and the history sentence names a channel other than web and System through `channels` (`engine/src/history-sentence.ts:119-127`), so a Fact the watch sets reads "from the FAC" once `fac` is there (`:160,224`), while the yearly start, a timer's, runs on the System's own channel and reads "System started the case."
- `start-case` takes inline values and intake values and creates the Record and the Form response in one transaction (`cases/start-case.ts:71-95`); its `prepare` runs the intake Form's Checks first (`:80-85`), and only a person can submit past a `require` Check (`docs/assisted-submission.md`). `lockTx` holds an advisory lock to the transaction's end (`service/src/sql.ts:25-26`); `casesNaming` finds a Party's Cases (`cases/reads.ts:228`). The job queue's `key` dedupes identical pending work per Organization.
- Party is Organization-level with `external_id` (`docs/data-model.md`, Parties; `service/src/bootstrap.ts:26-49`). Evidence kinds are `document` and `form_response`; `reference` is Phase 2 (`docs/data-model.md`, Evidence).
- No Project setting exists yet; `organization_settings` is the only settings table (`docs/data-model.md`). The System's row in `docs/tenancy-and-authorization.md` (Actors) says what it does; the roadmap's Public records line says what the adapters may do.

## The registry

What was verified about the FAC's API on 2026-10-10, and the one row still unverified, is the registry table in the research notes; the design below rests on the verified rows only.

## The design

### The port

`packages/ports/src/audit-filings.ts`, about 40 lines:

```ts
export interface AuditFiling {
  reportId: string;
  fiscalYearEnd: string; // ISO day
  acceptedOn: string; // ISO day of the FAC's original acceptance
  entityType: "state" | "local" | "tribal" | "higher-ed" | "non-profit" | "unknown";
  federalExpenditures: number | null;
  listingsWithFindings: string[]; // "93.568", sorted, unique
}
export interface AuditFilingsPort {
  /** Filings with a fiscal year end on or after `since`, newest first, one per fiscal year end.
   *  Refuses `invalid_input` for a malformed UEI before any call; `timeout` and `provider_error` as boundedFetch. */
  lookup(input: { uei: string; since: string; signal?: AbortSignal }): Promise<AuditFiling[]>;
}
```

`Ports` gains `auditFilings?: AuditFilingsPort`. A UEI the registry does not know answers an empty list, since absence is a fact. One filing per fiscal year end: a resubmission changes `reportId` and never `acceptedOn`, so a later resubmission cannot move the 200.521(d) clock. No new error code; a 429 is `provider_error` naming the status. The suite, `auditFilingsContract(name, make)`, takes a fixture with a known UEI and its expected filings, an unknown UEI, and a malformed one, and asserts: the answer for each; `since` respected; ISO days; listings in `NN.NNN` form, sorted and unique; `invalid_input` before any call; a lookup is a pure read (two reads equal).

### The adapters

- `file` in `adapters/local`: `fileAuditFilings({ path })` reads one JSON file of answers in the port's own shape keyed by UEI, as `fixtureModel` reads its answers; about 30 lines. Dev reads `dev/audit-filings.json`, the Kettle Basin sample's four invented UEIs with no filings, so a fresh start and every API test find it; the demo reads `.data/audit-filings.json`, which its seed renders from the sample's own fiscal year ends; the adapter's tests read their fixture in `adapters/local/src/fixtures`; a boundary profile reads a file an operator fills from the FAC's bulk download with a tool that is Left.
- `adapters/audit-filings`, new: `facAuditFilings({ key })` makes two calls per UEI, `general?auditee_uei=eq.{uei}&fy_end_date=gte.{since}&select=...` and `federal_awards?report_id=in.(...)&select=...`, 10 seconds each through `boundedFetch`, and exports its host (`FAC.host = "api.fac.gov"`) as `CLAUDE` does. A message never names the UEI or the key.
- Profile: `adapters.audit_filings: "none" | "file" | "fac"` (one flat key, as every port has), `none` when left out; `allowed_services.audit_filings: [{ adapter: "fac", host: "api.fac.gov" }]`, matched on host alone by a check beside `allowedModelService`; key `fac-key` through the KMS port. Shapes: dev any; SaaS `fac`, `file`, `none`; state-local, federal civilian, and IL5 `file` and `none`. `PortErrorCode` gains `AuditFilingsErrorCode`, the existing codes.

### The setting and the watch

New table `project_audit_watches` (`organization_id`, `project_id`, `process_id`, `starts_cases` boolean false, `created_by_actor_id`, `created_at`, `updated_at`), unique on Project, RLS Project-scoped, read by the System in its bound session, UPDATE of `process_id` and `starts_cases` under `project.manage`, DELETE to turn the watch off. `get-project` returns the watch. One operation, `update-project-audit-watch` (tier 2, `project.manage`, confirmed "Change how this project watches single audits."), a soft write audited `settings.changed`. It refuses a deployment that reads no registry and has `starts_cases` off (422 `registry-unavailable`: "This deployment does not read the FAC."), a Process whose Object lacks a slug the watch needs (422 `attribute-missing`: "Audit year needs an attribute with the slug fac_report_id."), and `starts_cases` on a Process whose intake Form carries a `require` Check, since only a person submits past one. Saving the row enqueues the Organization's next sweep.

The slugs are fixed, held by the template's constants and checked at update and again at each sweep (an Object that lacks one, or holds it archived, is told once to the Project's managers, "Audit year needs an attribute with the slug fac_report_id.", and its Project is not read; a Process version cannot remove an Object's Attribute): on the Audit year, `party`, `entity_type`, `fiscal_year_end`, `federal_expenditures`, `assistance_listings`, `fac_report_id`, `audit_accepted`, `fac_findings` (yes or no, "The FAC lists findings on our listings"); on the Subaward, `party`, `period_of_performance_start`, `period_of_performance_end`, `assistance_listings`. The Subrecipient monitoring plan's T3 carries them, adds `fac_findings`, and gives the Audit required table its row "Federal expenditures not set: yes".

A watched Party is one with `external_id` named through `party` by an open Case of any Process in the Project, so a subrecipient whose latest Audit year has ended stays watched while its Subaward is open. A person opts a Party in by starting its first Audit year Case by hand, which gives the watch its fiscal year end and entity type; a Party whose Cases have all ended leaves the watch.

### The jobs

- `audit-watch-sweep`, per Organization, keyed by slot, daily at 06:00 UTC and the Organization's minute of that hour from its id (the FAC's day is not stated, and a missed weekly run would double the lag; equal values write nothing, and two calls per Party a day sit far under 1,000 an hour). It skips archived Projects, checks each Project's fixed slugs once, enqueues one `audit-watch-party` job per Project and watched Party keyed by them and the slot, skips a malformed `external_id` and tells the Project's managers once ("The external id of Ferncliff Housing Alliance is not a UEI.", keyed by that value's row, not the slot), and schedules the next slot while any watch row exists in the Organization; `onFailed` schedules it too.
- `audit-watch-party` reads the watch in one transaction, calls `lookup` outside any transaction with `since` the earliest fiscal year end among the Party's open Audit years (none when `adapters.audit_filings` is `none`), then writes in one more, as the System on channel `fac` (the worker's `transaction` takes a channel). Its `failure` raises to the Project's `project.manage` holders: "Single audit watch failed" while trying to "read the FAC for Ferncliff Housing Alliance".
- Facts: for each filing whose fiscal year end equals, exactly, an open Audit year Record's `fiscal_year_end` for that Party, it calls `update-record` with `fac_report_id`, `audit_accepted`, `federal_expenditures`, and `fac_findings` (yes when `listingsWithFindings` meets the Record's `assistance_listings`), each only when the Fact was never set or its current value came on channel `fac`, so a Fact a person cleared stays clear; otherwise it writes nothing. A changed `audit_accepted` moves Management decision's deadline through `reevaluate`, recorded "Management decision is now due on 20 November 2026, not 15 November 2026." It never sets Findings on our subaward or Repeat finding, which are a person's judgement at Audit review under 200.332(e)(4); `is_repeat_finding` is not read.
- Starting a Case (P3): the party job's first transaction, before the port is asked, so it runs on `none`. When `starts_cases` is on and the Party's latest Audit year, ended or not and not archived, has a fiscal year end plus 12 months (counted with `monthEnd`) that has passed, the year to start is the one just ended, the latest's end plus 12 months as often as has passed, never an older one, so a Party re-funded after a gap starts at the current year; the job takes `lockTx(tx, "audit-year", "{project}:{party}:{fy}")`, finds no Record with that Party and fiscal year end, and runs the `start-case` handler as the System on its own channel `system`, since a timer starts the year, not the FAC (ADR 0015), with the Audit year Form's values: Party; Entity type copied from the latest Audit year; Fiscal year end; Assistance listings as the union of those on the Party's Subaward Records in the Project whose period of performance overlaps the year; Federal expenditures unset, so Audit required is yes and the nine-month clock runs until the FAC or a person fills it. The Subaward is the Object with the slug `subaward`, not archived, the Project's before the Organization's, whose fixed slugs the setting and each sweep check when `starts_cases` is on. With no overlapping Subaward nothing is guessed: the start is refused and told once per Party and year to the Project's managers, "No subaward of Ferncliff Housing Alliance in this project covers the year ending 30 June 2027, so its audit year was not started.". A start `start-case` refuses (a `require` intake Check added after the watch was saved, an archived Process, a required field the Form added, a missing Entity type) is told the same way, once per Party and year, with its cause: "The audit year of Ferncliff Housing Alliance ending 30 June 2027 was not started: Only a person can start a case of this process, since its intake form has a check set to require."; the job goes on to the FAC's Facts. The history says "System started the case." and the timeline "Started by System on 1 July 2027."; the Assignments and notices follow as for any start. The System asks for no intake Check run, so a Check at `advise` never runs on a Case it started.

### What never happens

- Evaluation never reads the registry. The port is called only by the job, outside any transaction, and the job writes through `update-record` and `start-case`, the paths a person uses.
- The System never decides: it sets raw Facts and starts a Case. The engine refuses a review or approval to any Actor that is not a person.
- A registry never overrules a person: a Fact a person wrote is left alone.
- No Evidence from a registry until `reference` Evidence exists. A rendering of an API answer stored as a Document would be our File presented as the registry's record; `reference` (a URL or identifier with its retrieval instant) is the honest kind; it waits with cited Decisions (Subrecipient monitoring plan, Answered 3). Until then the channel on each Attribute value says where it came from.
- A boundary profile calls nothing outside its boundary: its shape allows `file` and `none` only, and the loader refuses `fac` there. The yearly start works on `none`.

### ADR 0011: Public registries by polled ports, written as the System's changes

ADR 0006 already covers a new port and its adapters. ADR 0011 decides what is new: the System's wider role (it sets the Facts a registry reports, on the registry's channel, never over a person's value, and starts a Case on a timer behind a Project setting that is off by default), the allowed-service list widened beyond models to registry hosts, and the pattern (poll, diff, write through the paths people use). Alternatives:
- **Automations** (Phase 3), the product's home for "start a Case on an event": a setting comes first because one event and one effect need no rule language; the setting becomes the first Automation when they come.
- **A webhook**: the FAC offers none; a push would still need the same compare-and-write.
- **Polling in the web client**: Principle 2's duty, nothing silently overdue, is the server's; the client may contact no other origin (`tools/check-client.ts`); and it cannot run in a boundary.
- **One bulk read per deployment** instead of a lookup per Party: comes when per-Party calls near the key's limit (Left).
- **Read-through external objects**: against ADR 0002 and the stored results the Audit package prints.

## What it needs that does not exist

| Gap | Package |
|---|---|
| The port, its suite, and `adapter-contracts`' row | P1 |
| Profile selection, allowed services for a non-model adapter, the key | P1, P5 |
| A Project setting, returned on `get-project` | P2 |
| A job's channel other than `system`; `fac` in the `Channel` enum and in `channels` (" from the FAC") | P2 |
| The template's `fac_findings` Attribute, the fixed slugs, and the Audit required row | T3 |
| A Party field on the intake Form | T2; P3 depends on it |

## Work packages

### P0. Specification, ADR 0011, and plan

This plan, its row in `docs/README.md`, the roadmap line pointing to it, the registry table in the research notes, ADR 0011 accepted, and these spec sentences:
- Deployment profiles, Ports and adapters: a row "Audit filings: file | FAC, or file | file | file | file"; Allowed services: "Audit filings: FAC `api.fac.gov`" in SaaS, none in boundaries; the profile file's `audit_filings` and its key.
- Tenancy, Actors, the System row: "never; it records re-evaluations and deadline events, adds an acknowledgement Requirement when a job fails, sends notices, and, for a Project that watches single audits, sets the Facts the FAC reports, never over a person's value, and starts a subrecipient's next Audit year Case when its fiscal year ends where the Project allows it."
- Case model, Commands: `start-case` gains "or the System, for a Project that watches single audits".
- Data model: `project_audit_watches`; channel `fac`. API surface: `update-project-audit-watch`, tier 2; `get-project`'s field. Security: the egress row names `api.fac.gov`.
- Roadmap: "set facts and add Evidence as the System and may add a discretionary Requirement" becomes "set facts as the System on the registry's channel, never over a person's value; add Evidence once `reference` Evidence exists; start a Case on a timer behind a Project setting".
- `DECISIONS.md` records the patterns and decisions below.

### P1. The port, the file adapter, and the profile

Spec: Deployment profiles, Ports and adapters, Profile file. Delivers the port, `auditFilingsContract`, `fileAuditFilings`, `dev/audit-filings.json`, the profile's `audit_filings` and the shape rules, the host check, the `adapter-contracts` row. Tests: the suite on `file`; "a boundary profile selecting fac refuses to start"; "a malformed file refuses with provider_error naming the file".

### P2. The watch and its Facts

Spec: Data model (table, channel), Tenancy (System row), API surface (operation, `get-project`), Audit package (section 6 unchanged). Delivers the table, RLS and grants, the operation, the two job kinds, the worker's channel, the enum and the engine phrase. Tests: "a FAC acceptance sets Audit accepted as the System on channel fac, and the deadline move is recorded"; "a person's Audit accepted is never replaced"; "a second run with nothing changed writes nothing" (no `attribute_values`, `case_history`, or `events` row); "fac_findings is yes only for findings on the record's listings"; "findings on our subaward and repeat finding are never written"; "a closed case's record is not touched"; "an archived project is skipped"; "saving the setting starts the chain, and deleting the last watch ends it"; "a registry the deployment lacks is refused at update"; RLS and grants, including the System's read; "a party job that runs out of attempts raises to project managers"; determinism: an Audit package as of after a no-change run equals one as of before it.

### P3. The yearly start

Spec: Case model, Commands (`start-case`); this plan's start sentences. Delivers the start path under the lock, and the demo's filings. Tests: "a fiscal year that ended starts one case, and the next run starts none"; "a year a person started by hand while the job waited is not started again"; "a latest year three years old starts the most recent ended year only"; "starts_cases off starts nothing"; "an older year with no record starts nothing"; "a party with no overlapping subaward starts nothing and is raised"; "a start refused for a require check added after the watch is told once, and the FAC still read"; "a process whose intake form carries a require check refuses starts_cases"; "the start works on none"; "a year is started once when two sweeps overlap"; the history, start, and refusal sentences in `writing.test.ts`; the demo seed's rendered filings, Marrow Hill's facts on channel `fac`, Ferncliff's untouched, and Marrow Hill's next year started, as of 10 October 2026, and Ferncliff's too as of 10 February 2027.

The demo: `pnpm dev:demo` renders `.data/audit-filings.json` from the sample's own fiscal year ends, Ferncliff's the latest 31 December on or before the first of the month 9 months before the run and Marrow Hill's the latest 30 June on or before the first of the month 12 months before it, so the file changes on 1 July and 1 October only; turns the watch on for the Subrecipient monitoring Project with `starts_cases` on; and its last drain runs the first sweep and its party jobs. The FAC fills Marrow Hill's year, which the seed leaves without FAC facts, its Attribute history showing System on channel `fac`; Ferncliff's, set by a person, stands; and the System starts each subrecipient's next year whose fiscal year has ended, Marrow Hill's in every month and Ferncliff's from January to September, so the demo holds ten cases in those months and nine from October to December. A server started for the demo reads the file when `OFRECORD_AUDIT_FILINGS_FILE` names it.

### P4. The live adapter

Spec: ADR 0011; Deployment profiles, Allowed services. Delivers `adapters/audit-filings` and the loader's builder. Tests: the suite against recorded replies served by a local fake (no network in CI); "the key is sent as X-Api-Key and never appears in a message"; "an unlisted host refuses to start"; one live call by hand before SaaS selects it, as for Claude.

### P5. The setting in the web app

Spec: Client architecture, Settings. Delivers a Project settings section "Single audits": the watch on or off, its Process, "Start a case for each fiscal year"; a palette entry. Tests: stories with axe; Playwright enabling the watch on the demo Project.

## Decisions

Each is the reversible choice.

1. One port for audit filings; SAM.gov exclusions get their own port with v1.5's screening (Left). A discriminated union over registries was two ports in one.
2. Query-based change data capture: compare and write the difference through `update-record`; no copy of the answer is stored, so no new history table.
3. The job writes four raw Facts and reads no repeat flag; the port carries no `repeat` field until a reader needs one.
4. A Fact is written only when never set or last written on channel `fac`, and one a person cleared stays clear, since the System never clears; a resubmission never changes `audit_accepted`.
5. The System starts a subrecipient's next Audit year when its fiscal year ends, not when a filing appears, so a non-filer's clock runs (the strategy's C1; Principle 2); a timer starts it, not the adapter, and it works on `none`.
6. Watching begins when a person starts a Party's first Audit year Case and ends when the Party has no open Case; the System starts the year just ended, never an older one, so a Party re-funded after a gap starts at the current year.
7. Daily at 06:00 UTC.
8. Duplicate starts are prevented by an existence check under an advisory lock, so two runs of the System start a year once; a person's hand start takes no lock, so a person's hand start in the same minute may leave two Cases, and a person closes one; two concurrent party jobs are one by the queue's key.
9. Fixed slugs, checked at setting time and at each run, not a mapping table; a table of its own, matching `organization_settings`.
10. Assistance listings for a started year come from the Party's overlapping Subaward Records, never copied from last year.
11. The `file` adapter reads JSON in the port's shape; no CSV reader; `fetch` is built in; no dependency.

## Order

P0 first. P1 any time after. P2 after P1 and T3 (the slugs). P3 after P2 and T2. P4 after P1, buildable beside P2, selected by SaaS with the first customer's Project. P5 after P2. The demo cut, on the `file` adapter, is P1 to P3 after T4; until P5 the demo seed enables the watch through the service.

## Acceptance rows

| # | Criterion | Test |
|---|---|---|
| R1 | Every adapter meets the port | the suite on `file` and `fac`; `pnpm adapter-contracts` lists both |
| R2 | A FAC acceptance sets Audit accepted as the System on channel `fac` (the Attribute history row), and the moved deadline is on the timeline | service test |
| R3 | A run with nothing changed writes nothing, and the Audit package is unchanged | row counts; determinism over the Case |
| R4 | The System never starts a year that has a Record, and never replaces a person's value | service tests |
| R5 | A fiscal year that ended gets its Case and its nine-month clock with no filing in the FAC | service test; the deadline sentence |
| R6 | A boundary profile cannot select the live registry, and the yearly start works on `none` | profile test; service test |
| R7 | Judgement Facts are never written by the System | service test scanning `attribute_values` by channel |

## Must keep

- Evaluation never reads a registry, a model, or a Check run.
- Reviews, approvals, waivers, and judgements stay with people; the System sets raw Facts and starts Cases.
- A registry never overrules a person.
- Every write is classified: `update-project-audit-watch` is a soft write; the job's writes are `update-record` (soft), under the Record's row lock and a share lock on each open Case, and `start-case`, under a lock on the subrecipient's year so two runs start it once.
- Boundary profiles call nothing outside the boundary.
- The Audit package prints stored results.

## Size

Code lines, tests and `testing/` apart, against `tools/size-baseline.json` as the Subrecipient monitoring plan leaves it (T1 to T3 add about 760 to `service`, T4 about 300 to `api`, each raised in its own commit); a package fails past the larger of 5 percent and 100 lines.

| Package | P1 | P2 | P3 | P4 | P5 | Total |
|---|---|---|---|---|---|---|
| ports | +40 | 0 | 0 | 0 | 0 | +40 |
| adapter-local | +30 | 0 | 0 | 0 | 0 | +30 |
| adapter-audit-filings (new) | 0 | 0 | 0 | +120 | 0 | 120 |
| engine | 0 | +1 | +14 | 0 | 0 | +15 |
| schemas | 0 | +35 | 0 | 0 | 0 | +35 |
| db | 0 | +29 | 0 | 0 | 0 | +29 |
| service | 0 | +283 | +106 | 0 | 0 | +389, raised in P2 after T3's growth |
| api | +40 | 0 | +29 | +30 | 0 | +99 |
| web | 0 | +1 | 0 | 0 | +120 | +121 |
| tools | +1 | 0 | 0 | 0 | 0 | +1 |

About 880 lines; the P2 and P3 columns are as built, the rest as planned. The new package enters the baseline in P4. Dependencies: none; `tools/tree-baseline.json` is unchanged.

## Risks

1. The FAC's refresh is weekly, so Audit accepted can lag a filing by up to a week; the deadline is flagged, never enforced.
2. A fiscal year end is matched exactly, so a 52-53 week year (27 June against 30 June) is not matched and the person enters the facts; the hint says so.
3. An auditee filing under another UEI (`additional_ueis`) is missed; the Party's `external_id` holds one UEI.
4. A tribe's suppressed audit is absent to an ordinary key; the template's tribal path stays a person's.
5. A person who starts the year by hand in the same week as the timer gets two Cases; a person closes one (`close-case`, reason "started twice").
6. A key shared across SaaS: 8 to 12 Parties an Organization, two calls each, daily, reaches 1,000 an hour at about 40 Organizations sweeping in one hour; the sweep spreads Organizations over the hour, each at its minute after 06:00 from its id, and the bulk read is Left.

## Questions for the owner

None is the owner's. The one the SAM.gov half raises, whether the company registers as an entity in SAM.gov for a system account, waits with it.

## Left

Each item with what brings it forward:

- SAM.gov exclusions come with v1.5's screening at onboarding, as an `exclusions` port setting a raw fact the Exclusion check reads, with the company's own SAM registration for a system account; an exclusion after award is 2 CFR 180.310's question for Enforcement review.
- `reference` Evidence for a FAC report comes with cited Decisions.
- A tool that turns the FAC's bulk download into the `file` adapter's JSON comes with a boundary customer.
- One bulk read per deployment comes when per-Party calls near the key's limit.
- Matching our own subawards by `passthrough_id`, the number we assigned, comes when the Subaward records its number.
- `additional_ueis` and several UEIs per Party come with a customer whose subrecipient files under two.
- A "last read" line in Settings comes when a customer asks whether the watch ran.
- The setting becomes the first Automation when Automations come.
- Other registries (USAspending, state registries) join as ports when a template needs one.
