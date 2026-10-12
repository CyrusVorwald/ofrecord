# Subrecipient monitoring template plan

The owner chose subrecipient monitoring under 2 CFR 200 as the first Phase 2 template (Core depth plan, Answered 3). This plan ships it on the engine as it stands after the core depth slice: deadlines from a fact, escalation, rule tables, `strict`, `plannableBy`, Conditions, a Party's Cases, and multi-Case packages. It adds a Party field to Forms, lets a seed Attribute name the Party Object, and changes three engine sentences: escalation in days, the `monthEnd` deadline clause, and the rule table facts named in "why this applies". The templates are what a pass-through entity runs under 2 CFR 200.332. The customer is the strategy's beachhead: a re-granting nonprofit with 8 to 12 subrecipients, which buys the per-subrecipient file its auditor samples (`~/dev/decision-infra/docs/business.md`, `discovery/01-jtbd.md` D1). The public records sources (the FAC and SAM.gov) are a separate plan, `docs/public-records-plan.md`, briefed by this one.

Like the other specifications, this plan capitalizes the terms the glossary defines; every sentence quoted as the product's follows "How the product writes". Research, sources, and dates are in [docs/research/subrecipient-monitoring.md](research/subrecipient-monitoring.md). "Subrecipient" is the regulation's spelling and the users' word, so the templates, Roles, Objects, and this plan use it.

**The citations in the brief are the 2020 letters.** Part 200 was revised on 1 October 2024 and has not changed since (eCFR versioner API, title 2 up to date as of 2026-10-07). In the current 200.332, (a) is the exclusion check, (b) the subaward's required information, (c) the risk evaluation, (d) specific conditions, (e) monitoring and the management decision, (f) the monitoring tools, (g) audit verification, (h) the pass-through's own records, (i) enforcement. This plan cites the current letters throughout.

## Patterns

Each package applies a known pattern, recorded in `DECISIONS.md` by T0.

- The risk evaluation is a DMN decision table with the `first` hit policy, as a priority scorecard: an override row first, then the conditions that raise the level, worst first, and `otherwise` low. Rows, not weighted scores, so each level names the rule that set it (Principle 8).
- Monitoring by risk is the risk-based supervision of bank examiners and of the single audit's own major program determination (200.518 to 200.520): one floor for everyone, more Requirements as the level rises, each applying by the table's result.
- A Case per subaward and a Case per subrecipient fiscal year is the engagement file of audit practice: one file per obligation and per period, cross-referenced by the entity they concern. The Party is the key that joins them, as an account joins opportunities in a CRM; the UEI is its `external_id`.
- Statutory clocks are durable timers counted from the fact that starts them (Temporal timers, BPMN timer events), flagged and never enforced.
- Remedies and specific conditions are corrective action tracking, as audit practice tracks a finding until its corrective action plan is verified: each is a Condition with an owner, a verifier, and a closure it blocks (200.339(a): "until the subrecipient takes corrective action"; 200.208(e): removed once satisfied). Nothing is a veto; no routine release is a break-glass act.
- What the regulation leaves to the pass-through (cadence, review points, levels) is the pass-through's own procedure, cited as its own Policy beside the regulation, so "why this applies" never claims the regulation says what it does not (Principle 8).

## Starting points in the code

- `Template` holds one `object`, one `form`, and one `process` (`service/src/templates/purchase-request.ts:10-29`), and `installTemplate` installs those and reuses Roles, Policies, and document types the Organization already has (`processes/index.ts:411-460`). Its Policies are placeholders, so no template yet carries real citations.
- An intake field maps to an Attribute of the Process's Object, and the field's type must equal the Attribute's (`forms/index.ts:232-260`). `formFieldTypes` has no reference type (`schemas/src/lists.ts`), so a Case can name its Party only by a later record edit, as `party-cases.spec.ts` does by PATCH. The web already renders and shapes `record_reference` values (`RowChoice`, `components/value-control.tsx:355-368`; `lib/intake.ts:148-149`). A Form response added toward a Requirement sets no fact, and the web has no `set-fact`; Record Attributes are edited on the record page, which re-evaluates the Record's open Cases.
- The built-in Party carries `external_id` (`bootstrap.ts:27-50`); a Party's Cases include those whose Record references it (C7a).
- `list-cases` filters by Process, state, assignee, overdue, Stage, Requirement, Milestone, Record, Party, and a start window; no Attribute filter (`contracts/cases.ts:282-295`). A multi-Case package takes ids or that filter (C7b).
- Escalation reads in hours ("720 hours after it is overdue", `engine/src/definition-sentences.ts:49-51`).
- Sentences name a Policy by its `name` (`evaluate/explain.ts:79-87`, `definition-sentences.ts:138`), so the Policy's name carries the citation.
- Rule tables take date literals and ranges (C2a); Checks on a document type run on upload toward review Requirements too (`assisted-submission.md`).
- `dev/model-answers.json` keys fixture answers by question id; `apps/api/src/demo.ts` seeds purchase requests from `dev/demo-cases.json` as the four realm users.

## The processes as a pass-through entity runs them

Parties: the pass-through's program office as Members holding the Roles (Grants manager, Finance director, Program officer); each subrecipient as a Party Record of kind organization, `external_id` its UEI, acting through the External Participants invited for it, who send its reports and its corrective action from an emailed link ([External Participants plan](external-participants-plan.md)); the auditor as a Party named on the audit Record, never an Actor. Two templates, Subaward monitoring and Single audit follow-up, sharing their Roles, Policies, and document types, enabled into one Project and joined by the Party; a pass-through may enable the audit follow-up alone, which is the strategy's v1.

**Subaward monitoring** (Object Subaward; intake Form Subaward). One Case per subaward. The intake asks the 14 elements of 200.332(b)(1), named as the regulation names them (subrecipient name; UEI; FAIN; Federal award date; period of performance start and end; budget period start and end; amount obligated by this action; total obligated; total committed; project description; the Federal agency, the pass-through, and the awarding official's contact; the amount under each Federal award with its assistance listing; R&D; indirect cost rate), only the dates and amounts required since (b) allows the best available information, and the risk factors of 200.332(c), required so the table never reads an unanswered one, with a text Attribute Reason for the level set beside the override. Each yes-or-no factor is a required choice of Yes and No. The subrecipient is a Party field (T2). The entity type (nonprofit, government, tribe, higher education, for-profit) is asked here and on the Audit year.

| Id | Name | Kind, who | Applies, depends | Cites | Deadline, other |
|---|---|---|---|---|---|
| determination | Subrecipient determination | review, Grants manager | always | 2 CFR 200.331 | Outcome Contract, not a subaward: rejects |
| exclusion | Exclusion check | review, Grants manager; asks for the SAM.gov exclusion record | after determination | 2 CFR 200.332(a), 2 CFR 200.214, 2 CFR 180.300 | `strict`; Outcome Excluded: rejects |
| risk | Risk assessment | review, Grants manager; asks for the risk assessment memo | after exclusion | 2 CFR 200.332(c), procedures | mandatory; Accept |
| agreement | Subaward agreement | submission, Grants manager; asks for the subaward agreement | after risk | 2 CFR 200.332(b) | Submit; Checks on the document type |
| agreement-approval | Agreement approval | approval, Finance director | after agreement | 2 CFR 200.332(b), 2 CFR 200.332(d) | `distinctFrom` agreement; Approve, Return, Reject |
| q1-reports to q4-reports | Quarter 1 reports, and so on | submission, the people invited for Subrecipient; asks for the financial report and the performance report | Monitoring stage | 2 CFR 200.328, 2 CFR 200.329, procedures | 3, 6, 9, 12 months and 29 days after Budget period start: 30 days after each quarter; escalated to Grants manager 14 days after it is overdue; Submit; hint "Add the quarter's financial report and performance report, then submit." |
| q1-review to q4-review | Quarter 1 review, and so on | review, Grants manager | after each quarter's reports | 2 CFR 200.332(e), procedures | no deadline of its own; Accept, Return to the quarter's reports with asks |
| desk-review | Desk review | review, Grants manager; asks for the desk review checklist | Monitoring level is moderate or high | 2 CFR 200.332(e), 2 CFR 200.332(f), procedures | 6 months after Budget period start; Accept, Accept with corrective action |
| site-visit | Site visit | review, Program officer; asks for the site visit report | Monitoring level is high | 2 CFR 200.332(f), procedures | 9 months after Budget period start; escalated to Finance director 14 days after it is overdue; Accept, Accept with corrective action |
| final-reports | Final reports | submission, the people invited for Subrecipient; asks for the financial report and the performance report | Closeout stage | 2 CFR 200.344, 2 CFR 200.328, 2 CFR 200.329, procedures | 90 days after Period of performance end; escalated to Grants manager 14 days after it is overdue; Submit; hint "Add the final financial report and performance report, then submit." |
| final-review | Final review | review, Grants manager | after final-reports | 2 CFR 200.344, 2 CFR 200.332(e), procedures | Accept, Return to final-reports with asks |
| records-considered | Records adjustment considered | acknowledgement, Finance director | Closeout stage | 2 CFR 200.332(h) | |
| closeout | Closeout | approval, Finance director | after final-review, records-considered | 2 CFR 200.344 | Approve, Return to final-review |
| specific-conditions | Specific conditions | review, Grants manager; asks for the notice of specific conditions and the notice to the Federal agency | discretionary, `plannableBy` Grants manager | 2 CFR 200.208, 2 CFR 200.332(d) | Impose: `satisfies_with_condition`, owner the people invited for Subrecipient, verifier Grants manager, blocks closure; hint "Name the condition, the action that removes it, and the time allowed." |
| enforcement | Enforcement review | review, Finance director | discretionary, `plannableBy` Finance director | 2 CFR 200.339, 2 CFR 200.332(i), procedures | No further action: satisfies; Withhold payments: `satisfies_with_condition`, owner the people invited for Subrecipient, verifier Finance director, at least one piece of evidence, blocks closure, hint "Name the corrective action that releases payments."; Terminate: satisfies, and closeout follows |

Milestones: Awarded (the five before award), Monitored (the reports and their reviews, the desk review, the site visit), Closed out (final, approved). Stages: Before award, Monitoring (from Awarded), Closeout (from Monitored). Each review returns to its own reports, with asks, so the subrecipient's person gets a new link naming what to send again; Closeout returns to Final review alone. Accept with corrective action on a desk review or site visit sets a Condition with the same owner, verifier, and closure as the management decision's (200.332(e)(2) asks corrective action after site visits and other monitoring, not only audits). A specific condition stays open as a Condition until the Grants manager verifies it, which is 200.208(e)'s removal; nothing is removed by `remove-requirement`. Withheld payments are a Condition too: OfRecord moves no money, the hold reads "Ada Approver set a condition on Enforcement review on 2 February 2027: Restore the match documentation. It blocks the end of the case until it is met.", and the Finance director verifies the corrective action to release it. Termination does not skip closeout (200.344(a)): the Period of performance end is edited on the record and Final reports' 90 days run from it. The quarterly deadlines sit on the subrecipient's submission, so the overdue flag lands on the subrecipient's person, and 14 days later the escalation asks the Grants manager, who chases or records what came on paper; the reviews have no deadline of their own, since each appears in the Grants manager's work when its reports arrive (Decision 3).

**Monitoring level** (rule table, `first`, cites 2 CFR 200.332(c) and procedures), inputs from Subaward Attributes: Level set by reviewer, Latest audit (clean, significant deficiency, material weakness, not required, overdue), Repeat finding, Fraud indicators, Open corrective action, Prior experience (same, similar, none), New personnel or systems, Federal monitoring (none known, satisfactory, issues found).

| # | When | Result | Reason |
|---|---|---|---|
| 1-3 | Level set by reviewer is high, moderate, or low | that level | A level set by hand overrides the factors. |
| 4 | Latest audit is material weakness or overdue | high | A material weakness or an overdue single audit calls for close monitoring. |
| 5 | Repeat finding is yes | high | A repeat finding shows corrective action did not hold. |
| 6 | Fraud indicators is yes | high | Signs of fraud call for close monitoring. |
| 7 | Latest audit is significant deficiency | moderate | A significant deficiency calls for a desk review. |
| 8 | Open corrective action is yes | moderate | A finding still being corrected calls for a desk review. |
| 9-11 | Prior experience is none; New personnel or systems is yes; Federal monitoring is issues found | moderate | each its own reason, as 200.332(c)(1), (3), (4); a row tests one input, since a row's entries all must hold |
| otherwise | | low | |

**Single audit follow-up** (Object Audit year; intake Form Audit year). One Case per subrecipient fiscal year, naming the Party, Entity type, Fiscal year end, Federal expenditures, and Assistance listings; Audit accepted, FAC report id, and FAC findings (whether the FAC lists findings on the listings we fund) are set later on the record by a person or by the single audit watch ([Public records plan](public-records-plan.md)); Findings on our subaward and Repeat finding are a person's judgement at Audit review. The Attribute slugs the watch reads are fixed by the template's constants: `party`, `entity_type`, `fiscal_year_end`, `federal_expenditures`, `assistance_listings`, `fac_report_id`, `audit_accepted`, `fac_findings`; on the Subaward, `party`, `period_of_performance_start`, `period_of_performance_end`, `assistance_listings`.

**Audit required** (rule table, `first`, cites 2 CFR 200.501 and procedures): for-profit, no (200.501(i)); Federal expenditures not set, yes (until the expenditures are known the clock runs, which is how a year the System started is chased); Fiscal year end before 30 September 2025 and Federal expenditures at least 750,000, yes; Fiscal year end on or after 30 September 2025 and Federal expenditures at least 1,000,000, yes; otherwise no. The $1,000,000 threshold reaches fiscal years beginning on or after 1 October 2024 (2025 Compliance Supplement, Part 1, after the August 2024 COFFA memorandum; the Federal Register notice and M-24-11 speak only of awards issued; the research notes), so the first year ends under it are 30 September 2025, 31 December 2025, 31 March 2026, and 30 June 2026; the date row is exact for twelve-month years.

| Id | Name | Kind, who | Applies, depends | Cites | Deadline, other |
|---|---|---|---|---|---|
| audit-obtained | Single audit obtained | review, Grants manager; asks for the reporting package | Audit required is yes | 2 CFR 200.512(a), 2 CFR 200.512(b), 2 CFR 200.332(g), procedures | 9 months after Fiscal year end, from month end to month end; mandatory; escalated to Finance director 30 days after it is overdue; Accept; hint "Take it from the FAC and set Audit accepted. A tribe that opted out of posting sends it directly. It is due sooner when the auditor reported early: 30 days after the report." |
| exemption | Audit exemption confirmed | review, Grants manager | Audit required is no and Entity type is not set to for-profit | 2 CFR 200.501, 2 CFR 200.332(g) | Accept |
| for-profit-terms | Compliance terms for a for-profit | review, Grants manager; asks for the subaward agreement | Entity type is for-profit | 2 CFR 200.501(i), 2 CFR 200.332(g) | Accept |
| audit-review | Audit review | review, Grants manager | Audit required is yes; after audit-obtained | 2 CFR 200.332(e), 2 CFR 200.332(g) | sets Findings on our subaward and Repeat finding; Accept, Return to audit-obtained |
| management-decision | Management decision | approval, Finance director; asks for the management decision letter | Audit required is yes and Findings on our subaward is not set to no; after audit-review | 2 CFR 200.521, 2 CFR 200.332(e) | 6 months after Audit accepted; mandatory |
| records-adjusted | Records adjustment considered | acknowledgement, Finance director | Audit required is yes and Findings on our subaward is not set to no; after management-decision | 2 CFR 200.332(h) | |

Management decision's Outcomes: Sustain with corrective action (`satisfies_with_condition`: owner the people invited for Subrecipient, verifier Grants manager, at least one piece of evidence, blocks closure; hint "Name the corrective action, its timetable, and the auditor's reference numbers for each finding."), Not sustained (satisfies), Return (to Audit review). Milestones: Reviewed (the Audit stage's Requirements), Resolved (both stages' Requirements, final, approved). A year whose findings are not yet judged stays open after Audit review until Findings on our subaward is set. Stages: Audit, Resolution.

The 200.512(a) clock: the audit is due 30 days after the auditee receives the auditor's report or nine months after the fiscal year end, whichever is earlier, so nine months is the outer bound. The template flags the outer bound; a subrecipient whose auditor reported early is due sooner, and the Grants manager's hint says so. The FAC counts nine months from a year end on a month's last day to the last day of the ninth month (its helpdesk's example puts a 30 June year end on 31 March; the research notes), where the engine's arithmetic says 30 March, a day early for the commonest nonprofit year end. T3 adds `deadlineFrom.monthEnd`: a deadline counted in months from the last day of a month lands on the last day of the month it reaches, as Oracle's ADD_MONTHS and the FAC count, opt-in per deadline since 200.521(d)'s six months keep the corresponding day. 200.512(a)(1) also moves a due day on a weekend or Federal holiday to the next business day; the template's flag on the calendar day is then early, never late (Left).

**The pass-through's own Audit package**: per subrecipient, a multi-Case package filtered by its Party (its subawards and audit years, the binder its auditor samples); per fiscal year, a package naming the year's Cases by id.

## What the templates need that does not exist

| Gap | Ships without it? | Workaround, or why first |
|---|---|---|
| A seed Attribute referencing the Party Object by slug | No, first (T1) | none |
| An intake field that names a Party | No, first (T2) | otherwise the Party is set by a record edit after start, and a Case missing it drops out of the binder unseen |
| Escalation said in days | No (T3, one sentence) | "720 hours after it is overdue" fails Principle 10 |
| A month deadline that keeps the month's end (`deadlineFrom.monthEnd`) | No (T3) | the single audit's day would be a day early for a 30 June year end |
| A Subaward reading its subrecipient's latest Audit year (facts across Cases) | Yes | Latest audit, Repeat finding, and Open corrective action are copied by hand onto the Subaward; Audit review's hint says so |
| A Case citing another Case's Decisions (OPEN_QUESTIONS 25) | Yes, Answered 3 | the management decision letter's Version is added as Evidence toward the Subaward's enforcement or desk review; Versions are shared across Cases |
| Public records sources, the FAC and SAM.gov | Yes | the grants manager enters Audit accepted from fac.gov and adds the SAM.gov record as a document; `docs/public-records-plan.md` |
| A Case started each fiscal year | Yes | started by hand from the Party's page until the public records plan's P3, where the System starts the next year when the fiscal year ends, behind a Project setting |
| A Requirement that recurs per period | Yes | four quarterly Requirements authored with fact deadlines; an annual subaward is the common case |
| A subaward amendment (200.332(b): unavailable information provided when obtained) | Yes | the record is edited and the change is on the timeline; the agreement is not re-approved |
| A non-intake Form that sets facts, and the web's `set-fact` | Yes | the factors are intake fields saved to the Subaward; reassessment edits them on the record page, which records the change on the Case |
| The rule-table editor (Core depth plan, Left: once a shipped template carries a table) | Yes | the tables ship in the template; a customer changes a row through `save-process-version` by API until the editor comes |
| Offices (OPEN_QUESTIONS 26) | Yes, not needed | the management decision is the pass-through's, one decision; a second program office funds through its own Subaward Case |
| A Condition on another Case (a finding holding the next award or draw) | Yes | the Condition blocks the audit Case's closure; Open corrective action on the next Subaward raises its level by rule 8 |
| A deadline on a Condition (the corrective action timetable, 200.521(a)) | Yes | the timetable is in the decision's text and the corrective action plan; its owner is not told overdue (Core depth plan, Left) |
| "Whichever is earlier" deadlines and the next business day (200.512(a)) | Yes | the nine-month outer bound, as above; a weekend day flags early |
| A Check comparing a choice or text with a fact; a document-type Check reading a second type | Yes | yes-or-no Checks reading the document and the fact; reference numbers checked by form |
| A Policy version chosen by the award's date, not the decision's | Yes | the 2024 text only, in force from 2024-10-01; Decision 4 |
| An Attribute filter on `list-cases` | Yes | the fiscal-year package names its Cases by id |

## Policies and the sentences they produce

One Policy per paragraph a Requirement rests on, its name the citation, its text the regulation's (public domain), in force from 2024-10-01: 2 CFR 180.300, 200.208, 200.214, 200.328, 200.329, 200.331, 200.332(a) through (i) as each is cited, 200.339, 200.344, 200.501 and 200.501(i), 200.512(a) and (b), 200.521. One Organization Policy, Subrecipient monitoring procedures, whose placeholder text the customer replaces with its own procedures, cited on every choice the regulation leaves to the pass-through: the quarterly cadence (200.328(b) sets quarterly as the most often), the desk review at 6 months and the site visit at 9, the escalation delays, the risk table's levels, the enforcement remedies, the single audit's $1,000,000 transition, and a year with unknown expenditures treated as needing a single audit. The name is what sentences print, so readers see the paragraph or the procedure. The regulation's texts live in one JSON file beside the template and are read at install; they are content, not code, and the commit says so.

Sentences the engine renders, each a test in T3 (checked against "How the product writes"); the names are the seed's:

- Definition: "Management decision: an approval by anyone with the Finance director role, after Audit review, when Audit required is yes and Findings on our subaward is not set to no, asking for the management decision letter, under 2 CFR 200.521 and 2 CFR 200.332(e), due 6 months after Audit accepted, mandatory."
- Deadline: "It is due on 20 November 2026, 6 months after Audit accepted."; before the FAC accepts, "It has no deadline until Audit accepted is set."; once passed, "It was due on 20 November 2026, 6 months after Audit accepted."
- Single audit: "It is due on 30 September 2026, 9 months after Fiscal year end."; definition "escalated to anyone with the Finance director role 30 days after it is overdue" (T3); notice lead "Single audit obtained is overdue and was escalated to you."
- Why it applies: "Site visit applies when Monitoring level is high, under 2 CFR 200.332(f), Subrecipient monitoring procedures, and 2 CFR 200.332(c). Repeat finding is yes. Monitoring level is high: rule 5 matched. A repeat finding shows corrective action did not hold."
- Moved deadline: "Management decision is now due on 20 November 2026, not 15 November 2026." when Audit accepted is corrected.
- Condition: "Ada Approver set a condition on Management decision on 3 November 2026: Carry out the corrective action for finding 2026-002. It blocks the end of the case until it is met."
- Strict: "Exclusion check is strict and cannot be waived."

The brief's sentence, "Management decision is due on 30 April 2027, 6 months after the audit was accepted, under 2 CFR 200.521(d).", is not what the engine says: the deadline and the citation are two sentences on the requirement, and the deadline names the Attribute. Keep it so (Decision 6); the Policy shows beside the deadline on every surface.

## Checks

Seven, all at `advise` (OPEN_QUESTIONS 11), on the v1 spine and the clocks; the purchase request has three, and each Check costs fixture entries, advice text, and a place in an evaluation set before it rises. Answer types: yes or no and value (amount, date); no score. A Check that reads a fact not yet set could not run, so the expenditures Check runs once Federal expenditures is known. Every Check has fixture entries in `dev/model-answers.json` keyed by its id, with `contains` matches that raise the concerns the sample documents plant (T4), so all run on `fixture` in dev and CI.

| Attached to | Checks |
|---|---|
| Single audit reporting package (subpart F) | a finding on the assistance listings we fund (yes or no, expect no); Federal expenditures (value amount, = fact, within 1); period end (value date, = fact Fiscal year end); a corrective action plan for each finding (200.511(c), 200.512(c)(4)) |
| Management decision letter (200.521) | the auditor's reference numbers for each finding (200.521(e)); sustained or not, with the expected action, for each finding (200.521(a)) |
| Subaward agreement (200.332(b)) | amount obligated (value amount, = field) |

The process asks for Return asks at `advise`, so a returned agreement lists the elements to fix. The other Checks the first draft listed (the agreement's elements, the risk memo, the SAM record, the notice) are in Left with this template's evaluation set.

## The sample package and the demo seed

Kettle Basin Community Action Agency, fictional, the dev Organization's name when the demo creates it, passing CSBG (assistance listing 93.569) and LIHEAP (93.568) funds under made-up FAINs (`DEMO26CSBG01`, `DEMO26LIHEAP01`) and UEIs (`DEMO0000BC01` and so on). Grants manager Rowan Reviewer, Finance director Ada Approver, Program officer Avery Admin: three of the realm users, so no realm change. Each subrecipient's person is an External Participant Avery Admin invites on its Party's page, on an `example` address: Marisol Tan for Brindle Creek Food Pantry, Owen Pruitt for Marrow Hill Senior Services (invited, then disabled), Dana Reyes for Ferncliff Housing Alliance, Jonah Whitlock for Quillon County Youth Works. Their acts run as their Actors on channel `email` through what their emailed page calls, and their notices go out with the others' when the seed ends, the first introducing who added them. Dates are set relative to the seed's clock, so each state holds whenever the demo runs, except Ferncliff's and Marrow Hill's fiscal year ends, the latest 31 December on or before the first of the month 9 months before the run and the latest 30 June on or before the first of the month 12 months before it, with Ferncliff's period of performance and both FAC acceptances counted from those days, so the FAC's answers the seed renders for the single audit watch change on 1 July and 1 October only ([Public records plan](public-records-plan.md), P3).

| Subrecipient | Federal expenditures | State the seed leaves | Shows |
|---|---|---|---|
| Brindle Creek Food Pantry | $410,000 | low; Quarter 1 reports sent by Marisol Tan and accepted; Quarter 2 reports waiting on her, her link in Mailpit; audit exemption confirmed | the floor; the exemption path; a participant's open ask |
| Marrow Hill Senior Services | $1,600,000 | moderate (a new finance director); Owen Pruitt invited, then disabled, so Quarter 1 reports read "No one at Marrow Hill Senior Services is invited." and, 14 days past due, its escalation asks Rowan Reviewer; desk review open; agreement amount differs from the form; its audit year filled by the FAC and overdue, since its single audit is not yet obtained, its management decision due in two months | rule 10; a value Check's concern; the single audit watch on channel `fac`; the System starting its next year when that has ended; a Party with no one invited |
| Ferncliff Housing Alliance | $2,900,000 | high (material weakness, repeat finding `{{audit_year}}-002`, the finding of the latest audit year, $4,180 questioned); Quarter 1 reports sent by Dana Reyes and accepted; Quarter 2 reports sent by her and returned by Rowan Reviewer ("The performance report covers July only.", asking "Send a performance report for the whole quarter"), her new link in Mailpit; site visit open, its report in; management decision due in a month; a specific condition imposed and open; its FAC facts set by a person | the clock, the specific condition's Condition, `plannableBy`; a person's values the watch leaves alone; a Return with asks reaching the subrecipient |
| Quillon County Youth Works | $1,200,000 | single audit a month overdue and escalated; Quarter 1 reports sent by Jonah Whitlock and accepted; payments withheld under a Condition Jonah has provided for from his link and the Finance director verifies | escalation, the hold, a participant's corrective action |

Documents under `dev/documents/subrecipient/`, plain text so text Renditions need no PDF: four agreements (Marrow Hill's amount differing from its form), two risk memos, Ferncliff's reporting package excerpt with a qualified opinion and finding `{{audit_year}}-002` on 93.568, a management decision letter missing a reference number, a notice of specific conditions, a SAM.gov exclusion extract. Every name is invented; a search before T4 lands confirms none matches a real organization.

## Work packages

### T0. Specification and plan

This plan, its row in `docs/README.md`, the pointer from the roadmap's Templates line, the Core depth plan's Answered 3 and Left list pointing here, the patterns and decisions in `DECISIONS.md`, and OPEN_QUESTIONS 21 saying the templates exist and the first customer still chooses. No glossary noun is added: subrecipient, subaward, and finding are Process and Object names, not product nouns. The public records plan takes its brief from the gaps table and the FAC rows above: its adapter sets raw facts only (FAC report id, Audit accepted, and whether the FAC lists findings on the assistance listings), and Findings on our subaward stays a person's judgement under 200.332(e)(4).

### T1. A seed Attribute naming the Party Object

Spec: Data model, Attributes (a seed reference names an Object by slug). Delivers: a seed `record_reference` Attribute names the Party Object by slug and resolves at install. Tests: "a seed reference to the party object resolves at install"; "the purchase request installs byte-equal to before". About 30 lines. Depends on nothing.

### T2. A Party on the intake Form

Spec: Data model, Forms (a `record_reference` field saving to a `record_reference` Attribute, limited to one Object); Client architecture, Forms. Delivers: `formFieldTypes` gains `record_reference`; the field validates the Record's Object; the web field is `RowChoice` over that Object's Records; the form editor offers the type. Tests: "start-case with a record_reference field names the party, and the party's page lists the case"; the stories' states with axe. Depends on nothing; buildable beside T1.

### T3. The templates

Spec: this plan's sections above; Process definition, Deadlines (`monthEnd`), Verification (escalation in days). Delivers: `packages/service/src/templates/subaward-monitoring.ts` and `single-audit-follow-up.ts` sharing `subrecipient.ts`, with the two Objects, Forms, tables, Roles, eleven document types (subaward agreement, risk assessment memo, SAM.gov exclusion record, financial report, performance report, desk review checklist, site visit report, notice of specific conditions, notice to the Federal agency, single audit reporting package, management decision letter), the Policies with their texts in `subrecipient-policies.json`, and the seven Checks; `templates`, now in `templates/index.ts` with the `Template` type, gains both; the engine says an escalation of whole days in days, in definition, change, and notice sentences, and `deadlineFrom.monthEnd` counts to the month's end with its definition sentence. Tests: "a 30 June year end is due 31 March, and 31 May is due 28 February"; "each template verifies with no blocking finding", its warnings listed; engine fixtures for each sentence in the Policies section; "a material weakness makes site visit apply, naming rule 4"; "an excluded party ends the case as rejected and exclusion cannot be waived"; "a fact deadline on Audit accepted moves when it is corrected"; "sustain with corrective action blocks resolved until verified"; "a grants manager imposes a specific condition, which stays open until verified, and a requester cannot"; "withhold payments blocks closed out until the finance director verifies the corrective action"; "a for-profit is asked for no single audit, and a fiscal year ending before 30 September 2025 uses 750,000"; `apps/web/e2e/subrecipient-monitoring.spec.ts` enabling both templates, starting a subaward naming a Party, setting a high factor, and reading the site visit and its reason; the Party's page and a package by Party. Depends on T1, T2. Leaves: a recurring Requirement; a Condition deadline.

### T4. The sample package and the demo seed

Delivers: `dev/documents/subrecipient/`, plain text whose `{{name}}` placeholders the seed fills with days counted from its run; `dev/demo-subrecipients.json`; `apps/api/src/demo-subrecipients.ts`, under the one `demo.ts` entry with the shared parts in `demo-common.ts`, seeds a Subrecipient monitoring Project with the four subrecipients as three of the users and each subrecipient's participant, driving the escalation, the specific condition, and the withheld payments' Condition, each user acting, every Case titled by its subrecipient, idempotent as today; the fixture entries; the new case page's choice of process (Client architecture, Starting a case); the Subrecipient liaison reading every Case, which the External Participants plan's EP3 replaced with each subrecipient's invited person acting by link (Decision 7). Tests: "the demo seed's run twice yields one set" and "the demo seed leaves the four subrecipients as the plan's table says"; "the agreement amount check raises a concern on Marrow Hill" against `fixture`; Playwright at 390 px and on the desktop: an Audit year started from the choice of process, the Party's page listing its Subaward and Audit year, its Management decision's due sentence, and A7, a sustained finding holding Resolved until its corrective action is verified; the choice's stories and the loader's branch. Depends on T3. This is the demo milestone and the pause for the owner.

## Decisions

Each is the reversible choice.

1. Two templates, Subaward monitoring and Single audit follow-up, each a Process per subaward or per subrecipient fiscal year, joined by the Party; enabled separately, since `installTemplate` already shares Roles, Policies, and document types, and the strategy's v1 is the audit follow-up alone. A subrecipient with two subawards is assessed twice with copied factors, where many pass-throughs assess once a year per subrecipient; that is the cost of the per-subaward file.
2. The risk factors are required intake fields saved to the Subaward; the level is a `first` rule table with an override row and a reason beside it; reassessment is a record edit, recorded on the Case.
3. Quarterly reports are four authored Requirements, each the subrecipient's submission by link followed by the Grants manager's review, which may return it with asks; the deadline sits on the submission, so the overdue flag lands on the subrecipient's person and the escalation then asks the Grants manager. The four quarterly submissions are asked from award and sort by their deadlines, so each quarter's link is minted at award, the later quarters' expire after 30 days, and their expired page offers a new one; a Requirement's opening day (`opensFrom` beside `deadlineFrom`), which asks a quarter when it opens and mints its link then, is Left, as no scheduled send would stop the Case waiting on the subrecipient before they are asked; a recurring Requirement waits for a second template that needs one.
4. The Policies carry the 2024 text, in force from 2024-10-01; a subaward under an older Federal award shows the newer paragraph letters. A dated second version comes if a customer audits pre-2024 awards.
5. One Condition per management decision, naming its findings, blocking the audit Case's closure; it does not reach the next Case.
6. The deadline sentence stays separate from the citation.
7. The subrecipient is a Party Record that acts through its invited External Participants: the reports, the final reports, and every Condition's provision ask them (`{ partyAttribute: "party" }`). The Subrecipient liaison Role is gone from the templates; a Process installed earlier keeps it until its Project saves a new version from the template, and `ensureRole` leaves the Role itself in place. A Party with no one invited waits on no one and says so, and the Grants manager records what came on paper once the escalation asks them; a Condition's provision has no escalation, so one asking a Party with no one invited waits until someone is invited (Left).
8. All Checks advise; an Organization raises them.
9. Remedies, specific conditions, and corrective action after monitoring are Conditions, never vetoes; termination satisfies and closeout follows (Answered 1).
10. The audit rule's edges are the Audit required table and the Entity type field: for-profits owe no single audit (200.501(i)), fiscal years ending before 30 September 2025 keep the $750,000 threshold, and a tribe that opted out of FAC posting sends the package directly and the Grants manager records the acceptance date the tribe reports.
11. Practice is cited as the pass-through's own Policy, never as the regulation.
12. The public records sources are their own plan, `docs/public-records-plan.md`, whose adapter may start an Audit year Case as the System behind a Project setting that is off by default (Answered 2).
13. `deadlineFrom.monthEnd` is opt-in per deadline: the FAC counts nine months from a year end to a month's end, while a clock from an ordinary date keeps the corresponding day.

## Order

T0 first (this document). T1 and T2 in parallel. Then T3, then T4, the demo milestone. Each package follows the loop in `CLAUDE.md` in its own worktree and lands as one pull request.

## Acceptance rows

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

## Must keep

- Evaluation never reads a model, a Check run, or a public source; the engine reads facts.
- Reviews, approvals, waivers, and Conditions stay with people.
- Every deadline is flagged, never enforced; each template day is the regulation's outer bound or the pass-through's own procedure, and the sentence says which.
- Every "why this applies" cites only a Policy that says what it is cited for.
- The Audit package prints stored results.

## Size

Code lines against `tools/size-baseline.json`; allowance the larger of 5 percent and 100 lines, accepted per package with its reason.

| Package | engine (6775) | schemas (5885) | service (19132) | web | api (3066) | Total |
|---|---|---|---|---|---|---|
| T1 | 0 | +10 | +20 | 0 | 0 | ≈ 30 |
| T2 | 0 | +30 | +40 | +40 | 0 | ≈ 110 |
| T3 | +30 | +5 | +700 | 0 | 0 | ≈ 735 |
| T4 | 0 | 0 | 0 | 0 | +300 | ≈ 300 |

T3 is mostly data: two definitions, two Forms, two tables, seven Checks, typed by `ProcessDefinition` and staying TypeScript; the Policies' texts are JSON and outside the count. T4 is sized from the purchase request seed (+352) with four users to drive.

## Risks

1. The regulation moves: OMB may revise part 200 again. T3 rechecks the eCFR and the current Compliance Supplement's part M before the Policies are written.
2. A short or long transition fiscal year is misread by the date row, which keys on the year end; the reviewer's override row corrects it.
3. A subrecipient that invites no one, or whose person leaves, sends nothing through OfRecord: its submissions wait on no one, the Case says so and links to the Party's People, and the escalation asks the Grants manager, who invites someone or records what came on paper under their own name. A Condition's provision is not escalated: it says no one is invited and waits until someone is.
4. A long definition makes the process page dense; its Stages carry it, and the fixture review reads it at 390 px: Subaward monitoring renders 28 sentences, about 5,600 characters, over 21 Requirements, since each quarter's reports and the final reports gained the Grants manager's review (23 sentences and about 4,300 characters over 16 before).

## Answered

The owner answered on 2026-10-10 by taking the recommendations below; `DECISIONS.md` records the reasons.

1. **Is withholding payments a Condition the Finance director verifies, or a veto lifted by override?** A Condition. 200.339(a) says "until the subrecipient takes corrective action"; a veto would block closeout, which 200.344(a) requires regardless, would make routine release a break-glass act, and would hand the vetoing Role `project.override`, the case OPEN_QUESTIONS 27 is waiting on.
2. **Do the FAC and SAM.gov sources ship under their own plan, and may their adapter start an Audit year Case when the FAC shows a new filing for a watched Party?** Their own plan: a new port, ADR 0011, an adapter package, two outside services with keys, and three unverified facts. Starting a Case decides nothing and is what makes the FAC watch the strategy's signature; the plan should allow it as the System, behind a Project setting.
3. **Do cited Decisions come forward now?** The owner chose this template because it would bring cited Decisions forward (`DECISIONS.md`; OPEN_QUESTIONS 25). This plan ships without them, adding the letter's Version as Evidence toward the Subaward's enforcement or desk review. They wait for the first customer's binder to ask.

## Left

Each item with what brings it forward:

- A Condition reaching another Case (a finding holding the next award or draw) comes once Cases cite one another (OPEN_QUESTIONS 25).
- A Subaward reading its subrecipient's latest Audit year comes with facts across Cases, with the same question.
- A deadline on a Condition comes with this template's first customer asking for the corrective action timetable to be told overdue.
- A recurring Requirement per period comes with a template needing monthly reports or a multi-year subaward.
- A Requirement's opening day (`opensFrom` beside `deadlineFrom`), so a quarterly ask is asked when its quarter opens and its link is minted then; until then the later quarters' links live 30 days and the expired page offers a new one.
- An escalation on a Condition's provision, so a Condition asking a Party with no one invited reaches the Grants manager, comes with a Condition's deadline.
- A Case started each fiscal year by hand comes to an end with the public records plan's P3; Automations cover the rest.
- A subaward amendment that re-runs the agreement and its approval comes with the first customer's modification.
- Cited Decisions across Cases come when the first customer's binder asks for them (Answered 3).
- The subrecipient's list of open asks comes with the portal; a monitoring edge comes with the Organization tree.
- "Whichever is earlier" deadlines and the next business day (200.512(a)(1) names Saturdays, Sundays, and Federal holidays) come once a customer's auditor tests the day; a Federal holiday calendar is the cost.
- A dated pre-2024 Policy version comes once a customer audits older Federal awards.
- The rule-table editor comes with the first customer that changes a row.
- Views in a template, and an Attribute filter on `list-cases`, come once the fiscal-year package is asked for by filter.
- The agreement, risk memo, SAM record, and notice Checks come with this template's evaluation set, before any Check is raised past `advise`.
