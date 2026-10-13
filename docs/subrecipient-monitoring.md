# Subrecipient monitoring

Subaward monitoring and Single audit follow-up are the first Phase 2 templates: what a pass-through entity runs under 2 CFR 200.332. Their customer is a re-granting nonprofit with 8 to 12 subrecipients, which buys the per-subrecipient file its auditor samples. They run on the Phase 2 engine: deadlines from a fact, escalation, rule tables, `strict`, `plannableBy`, Conditions, `partyAttribute`, a Party's Cases, and packages of several Cases. Research, sources, and dates are in [research/subrecipient-monitoring.md](research/subrecipient-monitoring.md). The patterns the templates apply, their choices, and the owner's answers of 2026-10-10 are in [DECISIONS.md](../DECISIONS.md) (the entries on The subrecipient monitoring templates apply known patterns; The subrecipient monitoring templates' choices, each the reversible one; The choices the subrecipient monitoring templates' build left open, each the reversible one; The owner's answers on the subrecipient monitoring plan, 2026-10-10; and EP3, the templates ask the subrecipient, and the demo). The code is in `packages/service/src/templates`: `subaward-monitoring.ts`, `single-audit-follow-up.ts`, and what both share, `subrecipient.ts`.

The templates cite part 200 as revised on 1 October 2024, unchanged since, by its current letters. In 200.332, (a) is the exclusion check, (b) the subaward's required information, (c) the risk evaluation, (d) specific conditions, (e) monitoring and the management decision, (f) the monitoring tools, (g) audit verification, (h) the pass-through's own records, and (i) enforcement. "Subrecipient" is the regulation's spelling and the users' word, so the templates, Roles, and Objects use it. Subrecipient, subaward, and finding are Process and Object names, not glossary nouns.

Every deadline is flagged, never enforced. Each day a template counts is the regulation's outer bound or the pass-through's own procedure, and the Policy the Requirement cites says which. Every "why this applies" cites only a Policy that says what it is cited for. Evaluation never reads a model, a Check run, or a registry: the engine reads facts.

## Parties and the two templates

The pass-through's program office are Members holding the templates' Roles: Grants manager, Finance director, and Program officer, each with Contributor's permissions. Each subrecipient is a Party Record of kind organization, its `external_id` its UEI. It holds no Role: it acts through the External Participants invited for it, who send its reports and its corrective action from an emailed link ([Tenancy and authorization](tenancy-and-authorization.md), Actors). The auditor is never an Actor.

The two templates share their Roles, Policies, and document types, so both enable into one Project, and the Party joins their Cases. A pass-through may enable Single audit follow-up alone. Subaward monitoring is one Case per subaward; Single audit follow-up is one Case per subrecipient fiscal year. Both Objects carry Subrecipient (slug `party`), a `record_reference` to the Party Object that the intake Form asks for, and Entity type (nonprofit, government, tribe, higher education, for-profit), required on the Audit year only. A Requirement that asks the subrecipient names `{ partyAttribute: "party" }`, read "the people invited for Subrecipient".

The eleven document types: subaward agreement, risk assessment memo, SAM.gov exclusion record, financial report, performance report, desk review checklist, site visit report, notice of specific conditions, notice to the Federal agency, single audit reporting package, and management decision letter. Each template installs the Roles it names and the document types and Policies its definition asks for and cites: Subaward monitoring names all three Roles, and Single audit follow-up the Grants manager and the Finance director. Both ask for Return asks at `advise`, so a returned agreement lists the elements to fix. In the tables below, "procedures" is the Organization Policy Subrecipient monitoring procedures.

## Subaward monitoring

Object Subaward; intake Form Subaward. The intake asks the 14 elements of 200.332(b)(1), named as the regulation names them: the subrecipient's name (the Party); its UEI; the FAIN; the Federal award date; the period of performance start and end; the budget period start and end; the amount obligated by this action; the total obligated; the total committed; the project description; the Federal agency, the pass-through, and the awarding official's contact; the assistance listings, with the amount under each Federal award; whether it is research and development; and the indirect cost rate. Of these, only the Subrecipient, the dates, and the amounts are required, since 200.332(b) allows the best available information. It then asks the risk factors of 200.332(c), each required so the Monitoring level table never reads one left unanswered: Latest audit (clean, significant deficiency, material weakness, not required, overdue), Repeat finding, Fraud indicators, Open corrective action, Prior experience (same, similar, none), New personnel or systems, and Federal monitoring (none known, satisfactory, issues found). Each yes-or-no factor is a required choice of Yes and No. Level set by reviewer (high, moderate, low) overrides the factors, with the text Attribute Reason for the level beside it.

| Id | Name | Kind, who | Applies, depends | Cites | Deadline, other |
|---|---|---|---|---|---|
| determination | Subrecipient determination | review, Grants manager | always | 2 CFR 200.331 | Subaward: satisfies; Contract, not a subaward: rejects |
| exclusion | Exclusion check | review, Grants manager; asks for the SAM.gov exclusion record | after determination | 2 CFR 200.332(a), 2 CFR 200.214, 2 CFR 180.300 | `strict`; Not excluded: satisfies; Excluded: rejects |
| risk | Risk assessment | review, Grants manager; asks for the risk assessment memo | after exclusion | 2 CFR 200.332(c), procedures | mandatory; Accept |
| agreement | Subaward agreement | submission, Grants manager; asks for the subaward agreement | after risk | 2 CFR 200.332(b) | Submit; the document type's amount Check |
| agreement-approval | Agreement approval | approval, Finance director | after agreement | 2 CFR 200.332(b), 2 CFR 200.332(d) | `distinctFrom` agreement; Approve, Return to agreement, Reject |
| q1-reports to q4-reports | Quarter 1 reports, and so on | submission, the people invited for Subrecipient; asks for the financial report and the performance report | Monitoring stage | 2 CFR 200.328, 2 CFR 200.329, procedures | 3, 6, 9, and 12 months and 29 days after Budget period start, which is 30 days after each quarter; escalated to Grants manager 14 days after it is overdue; Submit; description "Add the quarter's financial report and performance report, then submit." |
| q1-review to q4-review | Quarter 1 review, and so on | review, Grants manager | after each quarter's reports | 2 CFR 200.332(e), procedures | no deadline of its own; Accept, Return to the quarter's reports with asks |
| desk-review | Desk review | review, Grants manager; asks for the desk review checklist | Monitoring level is moderate or high | 2 CFR 200.332(e), 2 CFR 200.332(f), procedures | 6 months after Budget period start; Accept, Accept with corrective action |
| site-visit | Site visit | review, Program officer; asks for the site visit report | Monitoring level is high | 2 CFR 200.332(f), procedures | 9 months after Budget period start; escalated to Finance director 14 days after it is overdue; Accept, Accept with corrective action |
| final-reports | Final reports | submission, the people invited for Subrecipient; asks for the financial report and the performance report | Closeout stage | 2 CFR 200.344, 2 CFR 200.328, 2 CFR 200.329, procedures | 90 days after Period of performance end; escalated to Grants manager 14 days after it is overdue; Submit; description "Add the final financial report and performance report, then submit." |
| final-review | Final review | review, Grants manager | after final-reports | 2 CFR 200.344, 2 CFR 200.332(e), procedures | Accept, Return to final-reports with asks |
| records-considered | Records adjustment considered | acknowledgement, Finance director | Closeout stage | 2 CFR 200.332(h) | |
| closeout | Closeout | approval, Finance director | after final-review and records-considered | 2 CFR 200.344 | Approve, Return to final-review |
| specific-conditions | Specific conditions | review, Grants manager; asks for the notice of specific conditions and the notice to the Federal agency | discretionary, `plannableBy` Grants manager | 2 CFR 200.208, 2 CFR 200.332(d) | Impose: `satisfies_with_condition`, owner the people invited for Subrecipient, verifier Grants manager, at least one piece of evidence, blocks closure; hint "Name the condition, the action that removes it, and the time allowed." |
| enforcement | Enforcement review | review, Finance director | discretionary, `plannableBy` Finance director | 2 CFR 200.339, 2 CFR 200.332(i), procedures | No further action: satisfies; Withhold payments: `satisfies_with_condition`, owner the people invited for Subrecipient, verifier Finance director, at least one piece of evidence, blocks closure, hint "Name the corrective action that releases payments."; Terminate: satisfies, and closeout follows |

Milestones: Awarded (the five before award), Monitored (the quarters' reports and reviews, the desk review, and the site visit), and Closed out (the four of closeout; final, approved). Stages: Before award, Monitoring (entered at Awarded), and Closeout (entered at Monitored). Specific conditions and Enforcement review sit in no Stage.

Each review returns to its own reports with asks, so the subrecipient's person gets a new link naming what to send again; Closeout returns to Final review alone. Accept with corrective action on a desk review or site visit sets a Condition: owner the people invited for Subrecipient, verifier Grants manager, at least one piece of evidence, blocking closure, hint "Name the corrective action, the time allowed, and what will show it is done." (200.332(e)(2) asks corrective action after site visits and other monitoring, not only audits). A specific condition stays open as a Condition until the Grants manager verifies it, which is 200.208(e)'s removal; nothing is removed by `remove-requirement`. Withheld payments are a Condition too: OfRecord moves no money, the hold reads "Ada Approver set a condition on Enforcement review on 2 February 2027: Restore the match documentation. It blocks the end of the case until it is met.", and the Finance director verifies the corrective action to release it. Termination does not skip closeout (200.344(a)): the Period of performance end is edited on the record, and Final reports' 90 days run from it.

The quarterly deadlines sit on the subrecipient's submission, so the overdue flag lands on the subrecipient's person, and 14 days later the escalation asks the Grants manager, who chases or records what came on paper. The reviews have no deadline of their own, since each reaches the Grants manager's work when its reports arrive. The four quarterly submissions are asked from award, so each quarter's link is minted then; a later quarter's link expires after 30 days, and its expired page offers a new one. A Party with no one invited waits on no one and says so ([Case model](case-model.md), Evaluation).

## Monitoring level

A rule table, `first`, citing 2 CFR 200.332(c) and procedures, over the Subaward's Level set by reviewer and its seven risk factors. A rule tests one input, since a rule's entries must all hold.

| # | When | Result | Reason |
|---|---|---|---|
| 1 to 3 | Level set by reviewer is high, moderate, or low | that level | A level set by hand overrides the factors. |
| 4 | Latest audit is material weakness or overdue | high | A material weakness or an overdue single audit calls for close monitoring. |
| 5 | Repeat finding is yes | high | A repeat finding shows corrective action did not hold. |
| 6 | Fraud indicators is yes | high | Signs of fraud call for close monitoring. |
| 7 | Latest audit is significant deficiency | moderate | A significant deficiency calls for a desk review. |
| 8 | Open corrective action is yes | moderate | A finding still being corrected calls for a desk review. |
| 9 | Prior experience is none | moderate | No experience with the same or similar subawards calls for a desk review. |
| 10 | New personnel or systems is yes | moderate | New personnel or new systems call for a desk review. |
| 11 | Federal monitoring is issues found | moderate | Issues found by Federal monitoring call for a desk review. |
| otherwise | | low | |

## Single audit follow-up

Object Audit year; intake Form Audit year. One Case per subrecipient fiscal year. The intake asks for Subrecipient, Entity type, Fiscal year end, Federal expenditures (left empty until known; until then a single audit is expected), and Assistance listings (one text value, the listings the pass-through funds, such as 93.568). FAC report id, Audit accepted, and FAC findings (whether the FAC lists findings on the listings funded) are set later on the record, by a person or by the single audit watch ([API and MCP surface](api-surface.md), Organization; [ADR 0011](adr/0011-integrations-and-the-api.md), section 1). Findings on our subaward and Repeat finding are a person's judgement at Audit review. The slugs the watch reads are fixed by the template's constants: on the Audit year, `party`, `entity_type`, `fiscal_year_end`, `federal_expenditures`, `assistance_listings`, `fac_report_id`, `audit_accepted`, and `fac_findings`; on the Subaward, `party`, `period_of_performance_start`, `period_of_performance_end`, and `assistance_listings`.

**Audit required** is a rule table, `first`, citing 2 CFR 200.501 and procedures.

| # | When | Result | Reason |
|---|---|---|---|
| 1 | Entity type is for-profit | no | Subpart F does not apply to a for-profit subrecipient. |
| 2 | Federal expenditures is not set | yes | Until its Federal expenditures are known, a single audit is expected. |
| 3 | Federal expenditures is at least 750,000 and Fiscal year end is before 30 September 2025 | yes | A fiscal year ending before 30 September 2025 with 750,000 or more expended needs a single audit. |
| 4 | Federal expenditures is at least 1,000,000 and Fiscal year end is on or after 30 September 2025 | yes | A fiscal year ending on or after 30 September 2025 with 1,000,000 or more expended needs a single audit. |
| otherwise | | no | |

Row 1 is 200.501(i). Row 2 keeps the clock running until the expenditures are known, which is how a year the System started is chased. The $1,000,000 threshold reaches fiscal years beginning on or after 1 October 2024 (2025 Compliance Supplement, Part 1, after the August 2024 COFFA memorandum; the Federal Register notice and M-24-11 speak only of awards issued), so the first year ends under it are 30 September 2025, 31 December 2025, 31 March 2026, and 30 June 2026. The date rows key on the fiscal year end, so they are exact for twelve-month years; a short or long transition year can be misread.

| Id | Name | Kind, who | Applies, depends | Cites | Deadline, other |
|---|---|---|---|---|---|
| audit-obtained | Single audit obtained | review, Grants manager; asks for the single audit reporting package | Audit required is yes | 2 CFR 200.512(a), 2 CFR 200.512(b), 2 CFR 200.332(g), procedures | 9 months after Fiscal year end, from month end to month end; mandatory; escalated to Finance director 30 days after it is overdue; Accept; description "Take it from the FAC and set Audit accepted. A tribe that opted out of posting sends it directly. It is due sooner when the auditor reported early: 30 days after the report." |
| exemption | Audit exemption confirmed | review, Grants manager | Audit required is no and Entity type is not set to for-profit | 2 CFR 200.501, 2 CFR 200.332(g) | Accept |
| for-profit-terms | Compliance terms for a for-profit | review, Grants manager; asks for the subaward agreement | Entity type is for-profit | 2 CFR 200.501(i), 2 CFR 200.332(g) | Accept |
| audit-review | Audit review | review, Grants manager | Audit required is yes; after audit-obtained | 2 CFR 200.332(e), 2 CFR 200.332(g) | Accept, Return to audit-obtained; description asks to set Findings on our subaward and Repeat finding on the record before deciding, and to copy Latest audit, Repeat finding, and Open corrective action onto the subrecipient's open subawards |
| management-decision | Management decision | approval, Finance director; asks for the management decision letter | Audit required is yes and Findings on our subaward is not set to no; after audit-review | 2 CFR 200.521, 2 CFR 200.332(e) | 6 months after Audit accepted; mandatory |
| records-adjusted | Records adjustment considered | acknowledgement, Finance director | Audit required is yes and Findings on our subaward is not set to no; after management-decision | 2 CFR 200.332(h) | |

Management decision's Outcomes: Sustain with corrective action (`satisfies_with_condition`: owner the people invited for Subrecipient, verifier Grants manager, at least one piece of evidence, blocks closure; hint "Name the corrective action, its timetable, and the auditor's reference numbers for each finding."), Not sustained (satisfies), and Return (to Audit review). Milestones: Reviewed (the Audit stage's Requirements) and Resolved (both stages' Requirements; final, approved). Stages: Audit, and Resolution (entered at Reviewed). A year whose findings are not yet judged stays open after Audit review until Findings on our subaward is set. A tribe that opted out of FAC posting sends its package directly, and the Grants manager records the acceptance date the tribe reports.

**The single audit's clock.** 200.512(a) makes the audit due 30 days after the auditee receives the auditor's report or nine months after the fiscal year end, whichever is earlier, so nine months is the outer bound. Single audit obtained flags the outer bound; a subrecipient whose auditor reported early is due sooner, and the Requirement's description says so. Its nine months count with `monthEnd`, as the FAC counts them: a 30 June year end is due 31 March, where keeping the day would say 30 March, a day early for the commonest nonprofit year end ([Process definition](process-definition.md), Deadlines). Management decision's six months (200.521(d)) keep the corresponding day. 200.512(a)(1) also moves a due day on a weekend or Federal holiday to the next business day, so the flag on the calendar day is then early, never late.

## The pass-through's Audit packages

Per subrecipient, a package of several Cases filtered by its Party: its subawards and audit years, the binder its auditor samples. Per fiscal year, a package naming the year's Cases by id, since `list-cases` has no Attribute filter ([Audit package](audit-package.md), Inputs).

## Policies

One Policy per paragraph a Requirement rests on, its name the citation and its text the regulation's (public domain), in force from 2024-10-01: 2 CFR 180.300, 200.208, 200.214, 200.328, 200.329, 200.331, 200.332(a) through (i), 200.339, 200.344, 200.501 and 200.501(i), 200.512(a) and (b), and 200.521. 200.521(d) is no Policy of its own, since 200.521's text holds it. One Organization Policy, Subrecipient monitoring procedures, carries placeholder text the customer replaces with its own procedures. It is cited on every choice the regulation leaves to the pass-through: the quarterly cadence (200.328(b) sets quarterly as the most often), the desk review at 6 months and the site visit at 9, the escalation delays, the risk table's levels, the enforcement remedies, the single audit's $1,000,000 transition, and a year with unknown expenditures treated as needing a single audit. Sentences print a Policy's name, so readers see the paragraph or the procedure. The regulation's texts live in one JSON file beside the templates, `subrecipient-policies.json`, and are read at install.

## Sentences

The engine renders these for the templates, each a test in `writing.test.ts`:

- Definition: "Management decision: an approval by anyone with the Finance director role, after Audit review, when Audit required is yes and Findings on our subaward is not set to no, asking for the management decision letter, under 2 CFR 200.521 and 2 CFR 200.332(e), due 6 months after Audit accepted, mandatory."
- Deadline: "It is due on 20 November 2026, 6 months after Audit accepted."; before the FAC accepts, "It has no deadline until Audit accepted is set."; once passed, "It was due on 20 November 2026, 6 months after Audit accepted."
- Single audit: "It is due on 30 September 2026, 9 months after Fiscal year end."; its definition ends "due 9 months after Fiscal year end, from month end to month end, escalated to anyone with the Finance director role 30 days after it is overdue, mandatory."; its notice leads "Single audit obtained is overdue and was escalated to you."
- Why it applies: "Site visit applies when Monitoring level is high, under 2 CFR 200.332(f), Subrecipient monitoring procedures, and 2 CFR 200.332(c). Repeat finding is yes. Monitoring level is high: rule 5 matched. A repeat finding shows corrective action did not hold."
- Moved deadline: "Management decision is now due on 20 November 2026, not 15 November 2026." when Audit accepted is corrected.
- Condition: "Ada Approver set a condition on Management decision on 3 November 2026: Carry out the corrective action for finding 2026-002. It blocks the end of the case until it is met."
- Strict: "Exclusion check is strict and cannot be waived."

The deadline and the citation are two sentences on the Requirement, and the deadline names the Attribute it counts from; the Policy shows beside the deadline on every surface.

## Checks

Seven, all at `advise` (OPEN_QUESTIONS 11), on the single audit, the management decision, and the agreement's amount; an Organization raises them. Answer types are yes or no and value (amount, date); none is a score. A Check that reads a fact not yet set cannot run, so the expenditures Check runs once Federal expenditures is known. Every Check has fixture entries in `dev/model-answers.json` keyed by its id, with `contains` matches that raise the concerns the sample documents plant, so all run on `fixture` in dev and CI.

| Attached to | Checks |
|---|---|
| Single audit reporting package (subpart F) | Findings on our listings: a finding on the assistance listings funded (yes or no, expect no); Federal expenditures (value amount, = fact, within 1); Audit period end (value date, = fact Fiscal year end); Corrective action plan: one for each finding (200.511(c), 200.512(c)(4)) |
| Management decision letter (200.521) | Reference numbers: the auditor's reference number for each finding (200.521(e)); Each finding decided: sustained or not, with the expected action, for each finding (200.521(a)) |
| Subaward agreement (200.332(b)) | Amount obligated (value amount, = field) |

## What the templates do without

Each item is on the [backlog](backlog.md). Until it comes, the templates work as follows.

- A Subaward does not read its subrecipient's latest Audit year: Latest audit, Repeat finding, and Open corrective action are copied by hand onto the Subaward, and Audit review's description says so.
- A Case does not cite another Case's Decisions: the management decision letter's Version is added as Evidence toward the Subaward's enforcement review or desk review, since Versions are shared across Cases.
- A Condition does not reach another Case: the management decision's Condition blocks the audit Case's closure, and Open corrective action on the next Subaward raises its level by rule 8.
- A Condition has no deadline: the corrective action timetable (200.521(a)) is in the decision's text and the corrective action plan, and its owner is not told overdue. A Condition's provision has no escalation, so one asking a Party with no one invited waits until someone is invited.
- No SAM.gov source: the Grants manager adds the SAM.gov record as a document.
- No Requirement recurs per period or has an opening day: the four quarterly Requirements are authored with fact deadlines, an annual subaward being the common case.
- No subaward amendment: the record is edited and the change is on the timeline; the agreement is not approved again.
- No Form outside the intake sets facts, and the web has no `set-fact`: the factors are intake fields saved to the Subaward, and reassessment edits them on the record page, which records the change on the Case.
- No rule-table editor: the tables ship in the templates, and a customer changes a row through `save-process-version` by API.
- No offices: the management decision is the pass-through's, one decision; a second program office funds through its own Subaward Case.
- No "whichever is earlier" deadline and no next business day: the single audit flags the nine-month outer bound, and a weekend day flags early.
- No Check compares a choice or text with a fact, and a document type's Check reads no second type: yes-or-no Checks read the document and the fact, and reference numbers are checked by form.
- No Policy version is chosen by the award's date: the 2024 text only, in force from 2024-10-01.
- No Attribute filter on `list-cases`: the fiscal-year package names its Cases by id.

## The sample package and the demo

Kettle Basin Community Action Agency is fictional: the dev Organization's name when the demo creates it. It passes CSBG (assistance listing 93.569) and LIHEAP (93.568) funds under made-up FAINs (`DEMO26CSBG01`, `DEMO26LIHEAP01`) and UEIs (`DEMO0000BC01` and so on). Rowan Reviewer is the Grants manager, Ada Approver the Finance director, and Avery Admin the Program officer: three of the realm users, so the realm does not change. Each subrecipient's person is an External Participant Avery Admin invites on its Party's page, on an `example` address: Marisol Tan for Brindle Creek Food Pantry, Owen Pruitt for Marrow Hill Senior Services (invited, then disabled), Dana Reyes for Ferncliff Housing Alliance, and Jonah Whitlock for Quillon County Youth Works. Their acts run as their Actors on channel `email` through what their emailed page calls. Their notices go out with the others' when the seed ends, the first introducing who added them. Every Case is titled by its subrecipient, and a second run adds nothing.

Dates are set relative to the seed's clock, so each state holds whenever the demo runs. The exceptions are Ferncliff's and Marrow Hill's fiscal year ends: the latest 31 December on or before the first of the month 9 months before the run, and the latest 30 June on or before the first of the month 12 months before it. Ferncliff's period of performance and both FAC acceptances count from those days, so the FAC's answers the seed renders for the single audit watch change on 1 July and 1 October only.

| Subrecipient | Federal expenditures | State the seed leaves | Shows |
|---|---|---|---|
| Brindle Creek Food Pantry | $410,000 | low; Quarter 1 reports sent by Marisol Tan and accepted; Quarter 2 reports waiting on her, her link in Mailpit; audit exemption confirmed | the floor; the exemption path; a participant's open ask |
| Marrow Hill Senior Services | $1,600,000 | moderate (a new finance director); Owen Pruitt invited, then disabled, so Quarter 1 reports read "No one at Marrow Hill Senior Services is invited." and, 14 days past due, its escalation asks Rowan Reviewer; desk review open; agreement amount differs from the form; its audit year filled by the FAC and overdue, since its single audit is not yet obtained, its management decision due in two months | rule 10; a value Check's concern; the single audit watch on channel `fac`; the System starting its next year when that has ended; a Party with no one invited |
| Ferncliff Housing Alliance | $2,900,000 | high (material weakness, repeat finding `{{audit_year}}-002`, the finding of the latest audit year, $4,180 questioned); Quarter 1 reports sent by Dana Reyes and accepted; Quarter 2 reports sent by her and returned by Rowan Reviewer ("The performance report covers July only.", asking "Send a performance report for the whole quarter"), her new link in Mailpit; site visit open, its report in; management decision due in a month; a specific condition imposed and open; its FAC facts set by a person | the clock, the specific condition's Condition, `plannableBy`; a person's values the watch leaves alone; a Return with asks reaching the subrecipient |
| Quillon County Youth Works | $1,200,000 | single audit a month overdue and escalated; Quarter 1 reports sent by Jonah Whitlock and accepted; payments withheld under a Condition Jonah has provided for from his link and the Finance director verifies | escalation, the hold, a participant's corrective action |

The subrecipients are in `dev/demo-subrecipients.json`, seeded by `apps/api/src/demo-subrecipients.ts`. The documents are under `dev/documents/subrecipient/`, plain text so text Renditions need no PDF, with `{{name}}` placeholders the seed fills with days counted from its run: four agreements (Marrow Hill's amount differing from its form), two risk memos, Ferncliff's reporting package excerpt with a qualified opinion and finding `{{audit_year}}-002` on 93.568, a management decision letter missing a reference number, a notice of specific conditions, and a SAM.gov exclusion extract. The reports, checklists, and notices the seed adds besides are written from the texts in `dev/demo-subrecipients.json`. Every name is invented.

## Acceptance criteria

| # | Criterion | Test |
|---|---|---|
| A1 | A new Organization enables both templates: two Processes, two Forms, real Policies, a clean verification report | registry test; Playwright on the enable page |
| A2 | A subaward names its subrecipient at intake, and the Party's page lists it | service test; Playwright |
| A3 | An excluded party cannot be funded: the case ends rejected and exclusion is never waived | engine fixture; registry test |
| A4 | The monitoring level follows the factors, explains its rule and its Policies, and a changed factor is on the timeline | engine fixture; service test on `update-record` |
| A5 | The single audit is due 9 months after the fiscal year end, flagged, and escalated after 30 days with one notice | service test; notice snapshot |
| A6 | The management decision has no deadline until Audit accepted is set, then is due 6 months after it | engine fixture |
| A7 | A sustained finding blocks resolution until the verifier accepts its corrective action | engine fixture; Playwright |
| A8 | A grants manager imposes a specific condition, which stays open and blocks closeout until verified; others cannot impose it | engine fixture; registry test |
| A9 | Withheld payments hold closeout until the finance director verifies the corrective action; termination still closes out | engine fixture |
| A10 | A for-profit owes no single audit; a fiscal year ending before 30 September 2025 uses the older threshold | engine fixture |
| A11 | A package per subrecipient and one per fiscal year generate deterministically | determinism over a Party's Cases |
| A12 | An agreement amount that differs from the form raises a concern, compared in code | seed test on `fixture` |
| A13 | The demo seed leaves the four subrecipients as the table says, and a second run adds nothing | seed test |

What the tests of A5 and A11 do not yet prove is on the [backlog](backlog.md), Test debt.
