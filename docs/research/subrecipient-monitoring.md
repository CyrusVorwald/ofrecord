# Research notes: subrecipient monitoring under 2 CFR 200

Research behind [docs/subrecipient-monitoring.md](../subrecipient-monitoring.md). Gathered 2026-10-10; the repository read at `a2b4a2d`. Marked **unverified** where no primary source could be read; the two clocks marked so in the first part are settled in the second.

## How the regulation text was read

- The eCFR web pages (`https://www.ecfr.gov/current/title-2/...section-200.332`) redirect automated clients to `unblock.federalregister.gov` (302), so WebFetch could not read them. The eCFR versioner API serves the same text: `https://www.ecfr.gov/api/versioner/v1/full/2026-08-18/title-2.xml?part=200&section=200.332` (needs `Accept-Encoding` compression). Fetched 2026-10-10 for 200.1, 200.110, 200.206, 200.208, 200.214, 200.305, 200.328, 200.329, 200.331, 200.332, 200.333, 200.339, 200.344, 200.501, 200.508, 200.511, 200.512, 200.513, 200.516, 200.521.
- Currency: `https://www.ecfr.gov/api/versioner/v1/titles.json` says title 2 is up to date as of 2026-10-07, last amended 2026-08-17. The version list for part 200 (`/api/versioner/v1/versions/title-2.json?part=200`) has no date after 2024-10-01, and title 2's changes since 2025 touch parts 300, 602-604, 910, and 930 only. **Part 200 is the 2024 revision, unchanged since 2024-10-01.**
- Not checked (web search budget spent): whether OMB has proposed a further revision of part 200 in 2025 or 2026 (for example under the August 2025 executive order on grant oversight), and the 2025 or 2026 Compliance Supplement's part 3, M (subrecipient monitoring). Both **unverified**; recheck before the Policies ship.

## The paragraph letters moved in 2024

The strategy material (`~/dev/decision-infra/docs/domain-primer.md`, `discovery/01-jtbd.md`) and the brief cite the 2020 letters. The current 200.332:

| Current | Says | 2020 letter used in the brief |
|---|---|---|
| 200.332(a) | verify the subrecipient is not excluded or disqualified under 2 CFR 180.300, including by SAM.gov | new in 2024 |
| 200.332(b) | every subaward identified as a subaward with the information listed: (b)(1)(i)-(xiv) the 14 Federal award identification elements; (b)(2) all requirements of the subaward; (b)(3) additional pass-through requirements; (b)(4) indirect cost rate; (b)(5) records access for the pass-through and auditors; (b)(6) closeout terms | (a) |
| 200.332(c) | evaluate each subrecipient's fraud risk and risk of noncompliance; consider (1) prior experience with the same or similar subawards, (2) results of previous audits, including whether it receives a single audit and whether similar subawards were audited as a major program, (3) new personnel or new or substantially changed systems, (4) extent and results of Federal agency monitoring | (b) |
| 200.332(d) | if appropriate, specific conditions under 200.208, and notify the Federal agency of them | (c) |
| 200.332(e) | monitor: (1) review financial and performance reports; (2) ensure corrective action on significant developments, single audit findings among them; (3) issue a management decision under 200.521; (4) resolve findings specific to the subaward, not cross-cutting ones | (d) |
| 200.332(f) | tools by risk: (1) training and technical assistance, (2) site visits, (3) agreed-upon procedures (200.425) | (e) |
| 200.332(g) | verify the subrecipient is audited as subpart F requires | (f) |
| 200.332(h) | consider adjustments to the pass-through's own records | (g) |
| 200.332(i) | consider enforcement under 200.339 | (h) |

200.521(c) cross-refers to "§ 200.332(e)", which confirms the current lettering.

## Clocks

- **Single audit due**: 200.512(a)(1) "within 30 calendar days after the auditee receives the auditor's report(s) or nine months after the end of the audit period (whichever is earlier)"; a due date on a Saturday, Sunday, or Federal holiday moves to the next business day; the cognizant agency may extend. The engine holds one deadline, so the template uses the nine-month outer bound and flags early rather than late.
- **Month-end clamp**: the engine adds calendar months and clamps (a 30 June year end plus nine months is 30 March). Whether the FAC counts it as 31 March (end of month) was **unverified** here and is settled below: it does.
- **Threshold**: 200.501(a) $1,000,000 expended in the fiscal year. That it applies to fiscal years beginning on or after 1 October 2024 was **unverified** here and is settled below: the 2025 Compliance Supplement states it; the Federal Register notice does not.
- **Management decision**: 200.521(d) "within six months of the FAC's acceptance of the audit report". (a) contents: sustained or not, reasons, expected auditee action, timetable for follow-up if corrective action is incomplete, appeal process ("should"). (e) the auditor's reference numbers (200.516(c)).
- **Reports**: 200.328(b) and 200.329(b): financial and performance reports no more often than quarterly unless a 200.208 specific condition says so; 200.328(c) quarterly reports due no later than 30 calendar days after the period, annual 90; 200.328(d) and 200.344(b) a subrecipient's final reports to the pass-through within 90 calendar days after the period of performance.

## Specific conditions and remedies

- 200.208(b) factors (SAM.gov or the risk assessment, compliance history, performance, financial capability); (c) conditions: (1) reimbursement rather than advance, (2) withhold authority to proceed to the next phase, (3) more detailed financial reports, (4) additional monitoring, (5) technical or management assistance, (6) additional prior approvals; (d) notice before imposing: nature, reason, action to remove, time allowed, how to ask for reconsideration; (e) removed promptly once satisfied.
- 200.339: specific conditions first; when they cannot remedy, (a) temporarily withhold payments, (b) disallow costs, (c) suspend or terminate, (d) recommend suspension or debarment to the Federal agency, (e) withhold further Federal funds, (f) other remedies.
- 200.331: the subrecipient versus contractor determination, case by case, five characteristics each way; "no single factor ... is necessarily determinative".
- 200.501(i): subpart F does not apply to for-profit subrecipients; the pass-through sets its own requirements.
- 200.512(b)(3): an Indian Tribe or tribal organization may opt out of public FAC posting and then sends its reporting package directly to its pass-through entities. A tribal sub-recipient's audit may not be in the FAC's public data, so the FAC adapter must not treat absence as non-filing.

## Public sources

- **FAC API** (`https://www.fac.gov/api/`, `/api/getting-started/`, `/api/dictionary/`, fetched 2026-10-10): free key from api.data.gov sent as `X-Api-Key`; `api.fac.gov` "is typically updated once per week on Wednesdays". Endpoints: `general`, `federal_awards`, `findings`, `findings_text`, `corrective_action_plans`, `passthrough`, and others. Fields the template maps: `general.report_id`, `auditee_uei`, `fy_end_date`, `fac_accepted_date`, `audit_year`; `findings.reference_number`, `type_requirement`, `is_material_weakness`, `is_significant_deficiency`, `is_questioned_costs`, `is_repeat_finding`, `prior_finding_ref_numbers`. Whether `passthrough` names the pass-through by UEI well enough to match a pass-through's own subawards is **unverified**.
- **SAM.gov Exclusions API** (`https://open.gsa.gov/api/exclusions-api/`, fetched 2026-10-10): `https://api.sam.gov/entity-information/v4/exclusions?api_key=…`, filter `ueiSAM`. Rate limits: a non-federal user with no role gets 10 requests a day; with a role, 1,000; a non-federal system account, 1,000. A pass-through needs a system account or a role for routine use.

## Strategy material (~/dev/decision-infra, read only)

- `README.md`: first product "subrecipient monitoring for federal pass-through entities".
- `docs/business.md`, "Who buys": beachhead is **re-granting nonprofits** (community action agencies, workforce boards, Area Agencies on Aging, Continuum of Care leads); then small and mid local governments; state agencies "opportunistic only"; tribal grants "a segment of #1, not a standalone" (`docs/market-research.md`). Typical buyer 8 to 12 sub-recipients, $3M to $15M federal. The moment: a CFO with a draft monitoring finding.
- `discovery/01-jtbd.md`: the deliverable is the per-sub-recipient binder (D1); the buying trigger is a finding (D2); the sharpest clock is the management decision (C3); FAC watch (C1) is the signature data trick; risk tiers low, moderate, high; risk-proportional conditions as tracked obligations (A4).
- `plan/roadmap.md`: v1 corrective-action kit (FAC watch, findings, management decisions, risk assessments, corrective-action tracking, binder); v1.5 report intake, chasing, desk reviews and site visits, SAM screening, 13-element (now 14) agreement checks; v2 sub-recipient portal.
- `gtm/briefs/bsnc-customer-brief.md`: BSNC is the first customer for shareholder enrollment and 8(a) subcontracts, not sub-recipient monitoring. The sub-recipient template's customer is the grants beachhead, not BSNC.
- The tuesday-test drafts use real organizations' public FAC data; nothing from them is copied into the templates.

## Repository facts the templates were built on

- `Template` (`packages/service/src/templates/purchase-request.ts`) holds one `object`, one `form`, one `process`; `installTemplate` (`processes/index.ts:411-460`) installs exactly those. Its Policies are placeholders, so no template yet carries real citations.
- An intake Form field maps to an Attribute of the Process's Object (`forms/index.ts:232-260`); `formFieldTypes` has no `record_reference` (`schemas/src/lists.ts`). A Form response added toward a Requirement sets no fact.
- The web has no `set-fact`; Record Attributes are edited on the record page, and a change re-evaluates the Record's open Cases (`records.spec.ts`).
- A Party's Cases include Cases whose Record holds the Party in a current `record_reference` (`party-cases.spec.ts` sets it by PATCH after start). The built-in Party has `external_id` (`bootstrap.ts:27-50`).
- `list-cases` filters: process, state, assignee, overdue, stage, requirement, milestone, record, party, started window; no Attribute filter.
- Escalation reads in hours only ("720 hours after it is overdue", `definition-sentences.ts:49-51`); `deadline-empty` refuses a deadline on the fact's own day.
- Policy names, not citations, appear in sentences (`evaluate/explain.ts:79-87`, `definition-sentences.ts:138`).
- Checks: a Form Check reads that Form's fields and runs while it is filled; at submit only the intake Form's Checks and a submission Requirement's document types are in scope. Value kinds are number, amount, date; a `choice` answer's `expect` is fixed, so no Check compares a choice or text with a fact.


# The two clocks, settled


Researched 2026-10-10. eCFR title 2 is current as of 2026-10-07; the eCFR version history shows the last substantive change to 200.501 and 200.512 was on 2024-10-01. Web search quota was exhausted, so every source was fetched directly: eCFR, GovInfo (the Federal Register text), fac.gov, the FAC helpdesk API, the FAC GitHub repository, and whitehouse.gov. cfo.gov (where the COFFA memoranda live) did not resolve from here (ENOTFOUND). AICPA GAQC pages returned only navigation without a login.

## 1. Due day for a 30 June fiscal year end

**Answer: 31 March.** Nine months is counted to the end of the ninth month, not to the same day of the month.

Evidence:

- **Regulation, 2 CFR 200.512(a)(1)** (current eCFR, https://www.ecfr.gov/current/title-2/part-200/section-200.512). It says "nine months after the end of the audit period (whichever is earlier)" and gives no day-counting rule. Statute 31 U.S.C. 7502(h), as quoted in M-24-11, uses the same words: "9 months after the end of the period audited".
- **FAC helpdesk, weekend article** (https://support.fac.gov/hc/en-us/articles/18792081120141, updated 2026-01-12). This is the deciding source. Its worked example: "if your 9 month due date falls on Sunday March 31, then it is due to the FAC on Monday April, 1." 31 March 2024 was a Sunday, so the example is a 30 June 2023 year end with a due day of 31 March. A year end that falls on the last day of its month gives a due day on the last day of the ninth month.
- **FAC helpdesk, normal due date** (https://support.fac.gov/hc/en-us/articles/18792108945677): "30 days after receipt of the auditor's report(s), or 9 months after the end of the fiscal year —whichever comes first."
- **fac.gov OMB announcements** (https://www.fac.gov/omb/archive/): "considered on time if they are submitted within nine months after their fiscal period end date." This gives no day convention.
- **2025 Compliance Supplement, Part 8 App. VII §V** (https://www.fac.gov/assets/compliance/2025-Compliance-Supplement.pdf, p. 8-VII-7): "Calculate the 'Due Date' ... as the earlier of (i) nine (9) months after the end of the audit period". It then compares the "FAC Accepted Date" to that due date. It gives no day convention.
- **FAC source code** (GSA-TTS/FAC on GitHub): nothing computes a due date or lateness. The FAC records the accepted date and leaves the comparison to agencies and auditors.
- **GAQC/AICPA**: not retrieved (login wall, no search quota). Practitioners commonly say "March 31 for June 30 year ends", but this pass did not confirm that from a GAQC page.

**Weekends and holidays.** Since the 2024 revision this rule is in the regulation itself. 200.512(a)(1) says: "If the due date falls on a Saturday, Sunday, or Federal holiday, the reporting package is due the next business day." (Federal Register text at 89 FR 30046, GovInfo https://www.govinfo.gov/content/pkg/FR-2024-04-22/html/2024-07496.htm; current eCFR.) The FAC applies the same rule in the helpdesk article quoted above.

**Extensions.** Also in (a)(1): "may authorize an extension when the nine-month timeframe would place an undue burden on the auditee." The FAC lists extended due dates at https://www.fac.gov/omb/.

**Convention to implement.** Add nine calendar months. If the period ends on the last day of its month, the due day is the last day of the ninth month. Otherwise use the same day of the month, clamped to the length of that month. This only changes the result for year ends on the last day of a month shorter than the target month:

| Year end | Due day |
|---|---|
| 30 June | 31 March |
| 30 April | 31 January |
| 30 November | 31 August |
| 28 or 29 February | 30 November |

30 September (30 June) and 31 December (30 September) give the same result under either method. Next, take the earlier of that day and the auditor's report date plus 30 calendar days. Finally, roll a Saturday, Sunday, or Federal holiday forward to the next business day. The regulation's wording suggests the rollover applies to whichever due date controls, but it does not say so explicitly.

## 2. Transition rule for the $1,000,000 threshold

**Confirmed: the threshold applies to fiscal years beginning on or after 1 October 2024.** The Federal Register document itself does not say this. It comes from the August 2024 COFFA memorandum, as relayed by the 2025 Compliance Supplement and the FAC.

- **Federal Register, FR Doc 2024-07496, DATES** (89 FR 30046): "The effective date for the final guidance is October 1, 2024." It continues: "Federal agencies may elect to apply the final guidance to Federal awards issued prior to October 1, 2024." The section-by-section discussion of 200.501 (89 FR 30100-01) explains the increase but sets no fiscal-year transition. The DATES section is written in terms of awards, not auditee fiscal years.
- **OMB M-24-11** (https://www.whitehouse.gov/wp-content/uploads/2024/04/M-24-11-Revisions-to-2-CFR.pdf): "Revisions are effective for all Federal awards issued on or after October 1, 2024." It also has no auditee-fiscal-year rule.
- **2025 Compliance Supplement, Part 1, Background** (p. 1-1): it says the 2024 revisions "increased the audit threshold to $1,000,000 for auditee fiscal years beginning on or after October 1, 2024." **This is the deciding sentence.** It matches the 2013 precedent quoted in the same paragraph ("$750,000 for auditee fiscal years beginning on or after December 26, 2014").
- **2025 Compliance Supplement, Part 8 App. VII** (p. 8-VII-6): "As indicated in the August 2024 COFFA Memorandum, the audit threshold and Type A program threshold will increase for audits of non-federal entities' fiscal years beginning on or after October 1, 2024." The COFFA memorandum is the original source, but cfo.gov was unreachable, so it was not read directly.
- **FAC submission guide** (https://www.fac.gov/audit-resources/submission-guide/about): "$1,000,000 or more for Fiscal Years starting on or after October 1, 2024" and "$750,000 or more for Fiscal Years starting before October 1, 2024".

So a fiscal year from 1 July 2024 to 30 June 2025 keeps the $750,000 threshold. The first 30 June year end under $1,000,000 is 30 June 2026. The 2025 Supplement itself "is effective for audits of fiscal years beginning after June 30, 2024", so it covers those $750,000 years too. That is why its examples show both amounts.

**200.501(i)** still reads as described in the current eCFR (https://www.ecfr.gov/current/title-2/part-200/section-200.501): "This subpart does not apply to for-profit organizations. As necessary, the pass-through entity is responsible for establishing requirements to ensure compliance by for-profit subrecipients." It goes on to say the subaward "must describe applicable compliance requirements" and lists pre-award audits, monitoring, and post-award audits as methods. The paragraph is titled "For-profit subrecipient". (a), (b), and (e) all read $1,000,000. No change since 2024-10-01.

## What the template should do

**Deadline.** For a 30 June year end, a template that prints 30 March is **a day early**. The FAC's own example puts the nine-month due day on 31 March. The template should:

1. Add nine months with an end-of-month rule: a month-end year end gives the last day of the ninth month.
2. Take the earlier of that day and the report date plus 30 days.
3. Move a Saturday, Sunday, or Federal holiday to the next business day.

**Threshold.** The rule table should test the start of the fiscal year, not its end. Use $1,000,000 when the fiscal year began on or after 2024-10-01, and $750,000 otherwise. A table keyed on fiscal year end needs to know the fiscal year's length. For a standard 12-month year, the test is "Fiscal year end ≥ 2025-09-30". The first year under the new threshold is the year ending 30 September 2025. For other year ends, the first is the one ending in the month before the new threshold's start month in 2025 or 2026: 31 December 2025, 31 March 2026, and 30 June 2026. "Fiscal year end ≥ 2025-09-30" is only exact for 12-month years. If the table can hold the fiscal year start date, it should test "Fiscal year start ≥ 2024-10-01", which is the sources' own wording and handles short or long transition years.

# The registry, as verified on 2026-10-10

For the single audit watch ([ADR 0010](../adr/0010-public-registries.md), sections 1 and 2; [API and MCP surface](../api-surface.md), Organization). Sources: fac.gov/api and its getting-started page, the FAC's data dictionary, the FAC's own source on GitHub (GSA-TTS/FAC, `search_forms.py`, `general_information.py`, `InstructionsFederalAwards.libsonnet`), and the api.data.gov developer manual.

| Fact | Status |
|---|---|
| FAC API at `api.fac.gov`, PostgREST, key from api.data.gov sent as `X-Api-Key`; a key has 1,000 requests an hour by default | verified |
| Production data "typically updated once per week on Wednesdays"; no push or webhook | verified |
| `general`: `report_id`, `auditee_uei`, `audit_year`, `fy_end_date`, `fac_accepted_date`, `entity_type` (`state`, `local`, `tribal`, `higher-ed`, `non-profit`, `unknown`), `total_amount_expended`, `is_public` | verified |
| `federal_awards`: `report_id`, `award_reference`, `federal_agency_prefix` with `federal_award_extension` (the assistance listing), `findings_count`, `is_passthrough_award` | verified |
| `passthrough.passthrough_id` is the number the pass-through assigned; the FAC holds no pass-through UEI anywhere | verified |
| An ordinary key does not see suppressed tribal audits; that needs separate Federal authorization | verified |
| `additional_ueis` lists an auditee's other UEIs | verified as a table |
| The bulk CSV download's columns equal the API's | **unverified**; not on the watch's path |
| SAM.gov exclusions: `api.sam.gov/entity-information/v4/exclusions`, `api_key` as a query parameter, filter `ueiSAM`, active records by default; 10 requests a day without a role, 1,000 with a role or a non-federal system account, whose requester must be associated with a registered entity | verified; deferred with SAM.gov |
