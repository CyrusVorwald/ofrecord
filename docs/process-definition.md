# Process definition

The versioned template a Case runs under: which Requirements can apply, how each is satisfied and by whom, how they group into Stages and enable Milestones, and what changes to Evidence and facts do to prior Decisions. How a live Case is evaluated and changed is in [Case model](case-model.md).

## Schema

A Process version's `definition` holds one `ProcessDefinition`. References to Roles, Forms, Policies, Attributes, Parties, document types, and Members are by slug, name, or email, so a definition is portable and templates create what they name. Fields marked `// 2` or `// 3` are absent from the Phase 1 schema; the Phase 1 validator rejects them. Fields marked `// A` belong to the assisted submission slice, which follows Phase 1 ([Assisted submission](assisted-submission.md)); they are accepted and verified from its first package, A1.

```ts
type ProcessDefinition = {
  schemaVersion: 2;
  name: string;
  description?: string;
  intake: string;                          // Form slug that starts a Case
  requirements: Requirement[];
  stages?: Stage[];
  milestones: Milestone[];
  tables?: RuleTable[];                    // 2
  impact?: ImpactPolicy;
  forms?: { form: string; checks: Check[] }[];                  // A: Checks on a Form this Process asks for, by slug
  documentTypes?: { type: string; checks: Check[] }[];          // A: Checks on a document type a Requirement asks for
  returnAsks?: { setting: "advise" | "require" };               // A: absent = a Return names no asks
  reminders?: { firstAfterDays: number; everyDays: number;       // working days; absent = the Organization's default
                warnBeforeDays: number; max?: number };          // 0 = no warning; max 0 to 20, default 5, 0 = none
  outlines?: Outline[];                                          // wave 6: page skeletons (ADR 0016, section 7)
  keyFacts?: string[];                                           // wave 7: at most 4 Attribute slugs, each a slug, each once, a notice, a chat card, and the top of an emailed page show of a Case, in order; absent = the first four facts
  meetings?: MeetingSettings;                                    // wave 6: capture and AI (ADR 0018)
  retention?: RetentionRule[];                                   // wave 6: absent = every class's default (ADR 0018, section 8)
};

type Outline = {                           // wave 6
  id: string;                              // unique among the outlines; stable across versions
  kind: "minutes" | "determination" | "memo";
  name: string;                            // "Risk determination"
  requirement?: string;                    // the Requirement whose Evidence the frozen page is meant to be
  facts?: string[];                        // Attribute slugs filled as a facts block, at the instant the page starts
  sections: { heading: string; instruction: string }[];   // at least one; headings unique
};

type MeetingSettings = {                   // wave 6; absent = the Organization's settings
  capture?: "off" | "notes" | "transcript";          // only lowers the Organization's
  ai?: "off" | "on";                                 // only lowers the Organization's
  captureRules?: CaptureRule[];                      // added after the Organization's; block or confirm only
};

type RetentionRule = {                     // wave 6; one per class
  class: "case_file" | "intermediary_transcript" | "personal_notes" | "brief"
       | "page_revision" | "context_item" | "lead";
  citation: string;                        // the records schedule it follows, 1 to 200 characters
  days?: number;                           // 1 to 3,650; only for the two classes the disposal job removes
};

type Requirement = {
  id: string;                              // unique among the requirements; stable across versions
  name: string;
  kind: "review" | "approval" | "submission" | "acknowledgement";
  description?: string;                    // shown as part of "why this is required"
  appliesWhen?: Applicability;             // absent = always applies
  dependsOn?: string[];                    // Requirement ids (satisfied or waived) or Milestone ids (reached); all must hold; an id naming both means the Requirement
  satisfiedBy: Satisfaction;
  assignment: AssignmentPolicy;
  requires?: {
    documents?: { type: string; min?: number; role?: string }[];   // document type slugs; role unique per Requirement; min default 1, 0 takes the type without asking for it (wave 7)
    evidence?: { min: number };                                    // Evidence of any kind, typed items included
    forms?: string[];                                              // 2
  };
  cites?: string[];                        // Policy slugs; versions in force at decision time are recorded
  distinctFrom?: string[];                 // decider must differ from these Requirements' deciders
  distinctFromSubmitter?: boolean;         // the person who submitted the case may not decide it; on for every new review and approval
  enforcement?: "mandatory" | "standard" | "strict";   // default standard; strict is 2
  discretionary?: boolean;                 // defined but not in the initial set; added by command
  plannableBy?: string[];                  // 2: Roles that may add it; `route` always may
  outcomes?: Outcome[];                    // default by kind: Approve for review and approval, Submit for submission, Acknowledge
                                           // for acknowledgement (all satisfies); plus Return (returns) for every kind but acknowledgement, when there is something to return to
  reassignableByAssignee?: boolean;        // default true for submission and acknowledgement, false otherwise
  nudge?: boolean;                         // wave 4: added, it holds no final Milestone and no close-case
  deadlineHours?: number;                  // wall-clock hours from the moment the Requirement first opens
  deadlineBusinessDays?: number;           // working days after the day it first opens, in the Organization's calendar; 1 to 3,660
  deadlineFrom?: { fact: string; months?: number; days?: number; monthEnd?: boolean;
                   nextBusinessDay?: boolean };   // 2: counted from a date Attribute; months at most 1,200, days at most 36,600
  opensFrom?: { fact: string; months?: number; days?: number; monthEnd?: boolean };   // 2: blocked until this day, counted as deadlineFrom counts
  escalation?: { afterHours: number; to: AssignmentPolicy };   // 2: an additional Assignment; never a state change
  fallback?: AssignmentPolicy;             // wave 5: asked when separation of duties leaves too few to decide it; never under all
  requireSignIn?: boolean;                 // a profile default of true is a floor
  requireAccessCode?: boolean;             // wave 7: with `{ partyAttribute }` only; its people enter a code the asker gives them
                                           // another way before their emailed page shows it; the Decision records `participant_link_code`
  completedBy?: { setAccessCode: string }; // wave 7: only on a task OfRecord adds, which setting that participant's access code
                                           // completes; it offers no Outcome and refuses every decision (`completed-by-operation`)
  checks?: Check[];                        // A
};

type Check = {                             // A: a typed question a model answers; see Assisted submission
  id: string;                              // unique in the definition; stable across versions
  name: string;
  question: string;                        // never built from submitted content
  answer: CheckAnswer;
  reads: CheckInput[];                     // at least one; nothing else reaches the model
  setting: "advise" | "require" | "decide";   // `decide`: Checks on submission and acknowledgement Requirements only
  threshold?: number;                      // 0 to 1; default 0.8; required for `decide`
  advice?: string;                         // shown to the requester on a concern
  sample?: number;                         // 0 to 1; the profile default is a floor
};

type CheckAnswer =
  | { type: "yes_no"; expect?: "yes" | "no" }                                        // default yes
  | { type: "choice"; choices: { id: string; label: string }[]; expect: string[] }
  | { type: "score"; min: number; max: number; expectAtLeast: number }
  | { type: "value"; of: "number" | "amount" | "date" | "text";                       // the model extracts; code compares
      compare: { op: "=" | "<" | "<=" | ">" | ">="; with: { field: string } | { fact: string }; within?: number } };
                                                                                    // `text` (wave 7): a short name, compared equal only, ignoring case and spacing

type CheckInput =
  | { field: string }                      // a Form field, by slug
  | { fact: string }                       // an Attribute, by slug
  | { document: string; role?: string }    // the text Rendition of the current Version of that type and role
  | { returnReason: true };                // the rationale of the Return that reopened the Requirement

type Satisfaction =
  | { any: true }                          // one satisfying Decision from any eligible Actor
  | { all: true }                          // one from every designated Member; `members` policy only
  | { atLeast: number }                    // n satisfying Decisions by distinct deciders
  | { eachOffice: true };                  // 2: one per office; `offices` or collect-table policy only

type AssignmentPolicy =
  | { role: string }                       // any Member holding the Role in the Project who can read the Case:
                                           // by `project.cases.read_all` there, or by having started it
  | { members: string[] }                  // designated Members, by email
  | { offices: string[]; role?: string }   // 2: Party slugs of kind organization
  | { partyAttribute: string }             // 2: the External Participants of the Party this `record_reference`
                                           // Attribute names; submission and acknowledgement only, `satisfiedBy`
                                           // any, never `requireSignIn`
  | { table: string; role?: string }       // 2: a RuleTable naming an office, or offices under `collect`
  | { app: string }                       // 2 (ADR 0014), built in wave 5: the App Actor of the App installed in the
                                           // Case's Project under this slug, or no one while none is; a Requirement's
                                           // own assignment only, never an escalation or a Condition's owner or verifier;
                                           // submission and acknowledgement only, decided by that App alone
  | { agent: string } | { automation: string };   // 3: submission and acknowledgement only

type Outcome = {
  name: string;
  effect: "satisfies" | "returns" | "rejects" | "vetoes" | "satisfies_with_condition";   // last two are 2
  returns?: string[];                      // for `returns`: Requirements reopened; default: the Requirements in dependsOn plus
                                           // the Requirements each Milestone in dependsOn or the Stage's entry Milestone requires
  condition?: ConditionSpec;               // 2: for `satisfies_with_condition`, which carries one
};

type ConditionSpec = {                     // 2: created by a `satisfies_with_condition` Decision
  text: string;                            // the hint shown before work starts; the decider writes the Condition's own text
  owner: AssignmentPolicy;                 // must provide the evidence
  requires?: { evidence?: { min: number } };
  verifier: AssignmentPolicy;              // confirms it is met
  blocks: { milestone: string } | { closure: true };   // the Milestone by its id
  deadlineDays?: number;                   // the owner's deadline, in days from the Decision that set it
  escalation?: { afterHours: number; to: AssignmentPolicy };   // the owner's escalation, as a Requirement's
};

type Stage = {
  id: string;                              // unique among the stages
  name: string;
  requirements: string[];                  // each Requirement in at most one Stage
  entersWhen?: string;                     // Milestone id; absent = entered at start
  completesAt: string;                     // Milestone id
};

type Milestone = {
  id: string;                              // unique among the milestones
  name: string;
  requires: string[];                      // Requirement ids
  final?: "approved" | "closed";           // a command that makes it reached, when it was not, ends the Case
};

type ImpactPolicy = {
  onEvidenceSuperseded?: "reconfirm" | "keep";    // default reconfirm
  onFactChange?: "reconfirm" | "keep";            // default reconfirm
  onDependencyReopen?: "reconfirm" | "keep";      // default reconfirm
  perRequirement?: { [requirementId: string]: Partial<ImpactPolicy> };
};

type Applicability =
  | { all: (Test | Applicability)[] }      // an Applicability among them is 2
  | { any: Applicability[] }               // 2
  | { not: Applicability }                 // 2
  | { table: string; is: UnaryTests };     // 2: the RuleTable by its id

type Test = { attribute: string; is: UnaryTests };
type UnaryTests = "-" | UnaryTest[] | { not: UnaryTest[] };   // "-" any value; a list: at least one
type UnaryTest =
  | Literal                                                   // equals; null = not set
  | { op: "<" | "<=" | ">" | ">="; value: Bound }
  | { from: Bound; to: Bound; open?: ("from" | "to")[] };     // 2: an end `open` names is left out
type Literal = number | string | boolean | null | { date: string };   // date is 2: a day, YYYY-MM-DD
type Bound = number | { date: string };                     // date is 2

type RuleTable = {                         // 2
  id: string;
  name: string;
  inputs: { attribute: string; values?: UnaryTest[] }[];
  output: { name: string; values?: Literal[]; otherwise?: Literal };
  hit?: "unique" | "any" | "first" | "collect";              // default unique
  rules: { when: UnaryTests[]; result: Literal; reason?: string }[];   // one `when` entry per input, in order
  cites?: string[];
};
```

## Meaning

Defaults are applied when a definition is verified or evaluated; the saved definition is exactly what the author wrote.

**Requirements.** An obligation, not a task; who is asked is the assignment policy. A Requirement is practicable: a person who understands it can look at the Case and say whether it is satisfied. Where it cites Policies, it is the author's interpretation of them; the engine enforces the Requirement, never the Policy. `requires.forms` (Phase 2) names Forms whose response must be added toward the Requirement, as `requires.documents` names document types: until a current response of each is added, it says "The Vendor questionnaire form response is missing."

A reference to a part, a Condition's `blocks.milestone`, a table test's `table` and each `impact.perRequirement` key, is an id as the part's own is, and a `keyFacts` entry a slug, so a save refuses any other text where it is written; a version saved before they were typed reads as it was stored (quality schemas, PR 5).

**Applicability** is evaluated from current facts. A Requirement that stops applying is withdrawn; one that applies again returns to open, and its unsuperseded Decisions count subject to the impact policy. Tests compare a fact with a literal of the same type; text and yes/no support equality only; a fact that is not set satisfies only `null`. A `{ date }` literal (Phase 2) compares with a date fact by day, and with a timestamp fact by its day in UTC. Ordered comparisons apply to numbers and, from Phase 2, dates; ranges (Phase 2) to both. A range holds between its bounds, each included unless `open` names it; one that starts after it ends is refused. `all` holds when every part holds, and from Phase 2 a part may itself be composed; `any` (Phase 2) holds when one of its parts holds, `not` when its part does not, and `{ table, is }` when the table's result passes the tests. A test of a table that gives no result has no answer, and so has `not` of it, an `any` that no other part makes hold, and an `all` that no other part makes fail; a Requirement whose applicability has no answer does not apply.

**Rule tables** (Phase 2) hold shared logic. A rule matches when every `when` entry is satisfied by its input, as a test is, but `-`, which matches whatever its input holds, set or not, as in DMN; `otherwise` answers when none does, and without it the result is not set. Under `unique` one rule at most matches; under `any` the matching rules must agree; under `first` the first that matches in order gives the result; under `collect` the result is every matching rule's that is set, which a test passes when one of them does. Each rule's `reason` appears in "why this is required", which names the Policies the table cites with the Requirement's. A table whose hit policy its matching rules break, two rules under `unique` or different results under `any`, gives no result, as DMN gives null. The rule checks refuse at save a table whose matching rules could break its hit policy (two rules that can both match under `unique`, rules that can match with different results under `any`), so at run time a table without a result is one no rule matched and `otherwise` does not cover; such a Requirement does not apply, as one whose fact is not yet set does not.

**Satisfaction** counts unsuperseded satisfying Decisions by distinct deciders, where the decider is the Actor acted for when acting on behalf, and a person counts once, as the delegate or as the Actor acted for. Under `all`, "every designated Member" is the current designation: only the deciders now eligible count, and the designated Members a separation-of-duties rule bars are not counted, so no one is asked who would be refused. Once satisfied, a Requirement stays satisfied under further satisfying Decisions; later Decisions are recorded and their other effects apply.

**Outcomes.** `satisfies` counts toward satisfaction. `returns` reopens the named Requirements and supersedes their Decisions; the returning Requirement stays open. `rejects` ends the Case as rejected. `vetoes` (Phase 2) blocks every Milestone requiring the Requirement, however many satisfying Decisions exist, until an override or reopen supersedes it; a vetoed Requirement takes no further Decision until then. A Return never supersedes a veto: one naming a vetoed Requirement is refused (`vetoed`), and only `override-veto` and `reopen-requirement` supersede it. A later satisfying Decision by the vetoer does not lift the veto. After an override, the Requirement stands by its other unsuperseded Decisions: satisfied if they meet its rule, otherwise open. `satisfies_with_condition` (Phase 2) counts and creates a Condition.

**Conditions** (Phase 2). An Outcome with effect `satisfies_with_condition` carries a `condition`; the author sets its owner, verifier, and what it blocks. The decider writes the Condition's text, required as a reason is; the `text` the author gave the `condition` is the hint the Assignment shows before work starts ([Product principles](product-principles.md), 3). A Condition is two `mandatory` Requirements of origin `condition`, `<requirement>-condition-<n>-provide` and `-verify`: the owner's submission and the verifier's acknowledgement, which depends on the owner's submission, is decided by someone other than its submitter, and has the Outcomes Accept and Return, a Return sending the submission back to the owner. The owner's is named by the Condition's text and described by the hint, with the `requires` the author gave; the verifier's is named "Confirm the condition was met: " and the text, so what a person reads says what to do (wave 7, EMA-X3). The author may give the owner's Requirement a deadline, `deadlineDays` days from the Decision that set it, carried as a deadline of that many times 24 hours from its opening, which is that Decision's instant, and an `escalation`, which verification checks as it checks a Requirement's. `n` counts the Conditions set on the Requirement, so no two share an id. Those ids are reserved: `duplicate-id` refuses a Requirement that takes one. A Condition is met once the verifier's Requirement is satisfied or waived. A Condition blocks its named Milestone, or under `closure` every final Milestone and `close-case`, and nothing else, through its verifier's Requirement; it is not an added Requirement. `rejects` is unaffected. A Condition still open is withdrawn when the Decision that created it is superseded, by whatever supersedes it, and while the Requirement it was set on does not apply, so it returns if that Requirement applies again: its two Requirements read withdrawn. One already met stays met. `migrate-case` is refused while an open Condition blocks a Milestone the new version lacks (`condition-blocks-missing`).

**Enforcement.** `mandatory`: cannot be removed; waivable under `waive` authority. `standard`: removable under `route`, waivable under `waive`. `strict` (Phase 2): neither removed nor waived. A Requirement is neither removed nor waived while its dependencies do not hold, so no mandatory Requirement is passed by. A vetoed Requirement is neither waived nor removed.

**Stages** answer "where is this case". A Stage is active from the moment its entry Milestone is reached until its completing Milestone is reached, both derived on every evaluation. Its entry Milestone is a dependency of every Requirement in it. Completing a Stage leaves its open Requirements open.

**Milestones** are reached when every listed Requirement is satisfied, waived, or not applicable and no open Condition blocks it. A later reopen, return, veto, or reconfirmation need un-reaches one; history records both instants.

**Requirements do not repeat.** One that must be met again is reopened by `returns`, `reopen-requirement`, or the impact policy; it keeps its identity and its earlier Decisions are superseded.

**Deadlines.** A Requirement opens when it first becomes present and applicable on the Case, and its opening day, if it has one, has come: at start, when added, when its applicability turns true, by migration, or on its opening day, so one that waits for others has its clock running while it waits, and its deadline covers theirs. A deadline from `deadlineHours` is counted from then in wall-clock hours, and one from `deadlineBusinessDays` in the Organization's working days: it falls due at the midnight that ends the n-th working day after the day it opened, in the calendar's time zone (where a clock change skips that midnight, as Santiago's and Havana's spring changes do, at the instant the new offset begins, 01:00, as Temporal's "compatible" rule reads a skipped time), so one opened on a day the calendar does not work counts its first day from the next one it does. Both are reset only by `reopen-requirement`; a Return does not reset them, but pauses the returning Requirement's (owner decision 2026-10-21): from the Return until every Requirement it named is held again by the same test that blocks the returning Requirement (satisfied, waived, removed, withdrawn, or no longer applicable), or the returning Requirement is reset or decided again, the deadline stops counting (a case that ends and reopens while the Return waits stays paused), as ServiceNow pauses an SLA while a ticket awaits the caller; the Requirement is then neither overdue nor escalated, its sentence says "Its deadline is paused until Quote is resubmitted.", and once it is back the deadline moves later by the pause, in wall-clock time for `deadlineHours` and for `deadlineBusinessDays` by the whole working days it held: the hours of working days the pause covers, in the calendar's zone, each working day 24 and a day off none, rounded to the nearest whole day, so 14 hours of one working day move it one day and two minutes over midnight none. The entry that ends the pause records the move as any moved deadline is recorded ("Approval is now due on 14 May 2026, not 11 May 2026."), and queues its new wake-up calls. The pause is read from the history alone, so a read as of any instant, and the Audit package's "met" or "missed", say the same. The Requirements it returned keep their own deadlines, which run. The working calendar is the Organization's: a time zone, working days of the week, and a holiday set, US federal (the eleven of 5 U.S.C. 6103, each on its observed day, a Saturday's the Friday before and a Sunday's the Monday after, computed by rule, Juneteenth only from 2021, the year it became one, so a deadline counted from an earlier fact comes out as OPM's calendar then had it), US federal for the Washington, DC, area (`us_federal_dc`: the same with Inauguration Day, a holiday under 5 U.S.C. 6103(c) for the DC-area workforce alone, on 20 January in each year after a presidential election, the Monday after when it falls on a Sunday, none in lieu of a Saturday, and no extra day when it is Martin Luther King, Jr.'s birthday; `us_federal` leaves it out, and an owner chooses it, off by default), or none; and the Organization's own closed days besides, a list of dates, as Jira, Zendesk, and Freshservice keep one, for an executive order's extra day off or a weather closure, which reach open cases as any calendar change does; an Organization that has confirmed none counts in UTC, every day a working day, with no holidays, so a business day is a day. Each Case keeps the calendar in force when it started, so a change of the Organization's calendar freezes the deadlines already set and reaches only cases started after it, as Intercom and HubSpot freeze theirs; an Organization administrator may "Recompute open deadlines" (`recompute-deadlines`), which first counts, with `dry_run`, how many open deadlines in how many cases it would move, and the web app asks to confirm that count before it does; it then moves every open case onto the calendar in force and records in the audit log who asked and how many cases and deadlines moved (`deadlines.recomputed`). Each case it moves gains a `reevaluate` entry by the System, appended like any other, that records the calendar before and after (`detail.calendar`) and each open deadline that moved, worded by the engine: "The open deadlines were counted again on the organization's working calendar. Deadlines now count in America/New_York, Monday to Friday, skipping US federal holidays. Before, they counted in UTC, every day, with no holidays. Legal review is now due on 8 May 2026, not 6 May 2026." A read as of an instant, and an Audit package, counts in the calendar the last such entry by then names, or the one the case started with, so a recompute never rewrites what an earlier read said, as ServiceNow keeps an SLA's record and logs the repair. An Assignment keeps the deadline as it was asked; a live read shows its Requirement's. No deadline ever decides: nothing approves, rejects, waives, or voids when one passes, as ServiceNow's approval timeout and DocuSign's expiry do; it is flagged, emitted, reminded, and escalated, never enforced. A deadline counted from a fact (`deadlineFrom`, Phase 2) is the fact's date plus the months given, on the same day of the month, or the month's last day when it has fewer, and then the days given. With `monthEnd`, a fact on the last day of its month counts its months to the last day of the month they reach, as the Federal Audit Clearinghouse counts a single audit's nine months: 30 June plus 9 months is 31 March, and 31 May plus 9 months is 28 February, or 29 February in a leap year; a fact on any other day keeps its day, so 15 June plus 9 months is 15 March with or without it. It is chosen per deadline, since a clock counted from an ordinary date keeps the corresponding day. With `nextBusinessDay`, a day the Organization's calendar does not work moves to the next one it does, as 2 CFR 200.512(a)(1) moves a single audit due on "a Saturday, Sunday, or Federal holiday"; a holiday counts on its observed day, the day federal offices close, so one due on Friday 3 July 2026, Independence Day observed, is due on Monday 6 July. It falls due at the midnight that ends that day in the calendar's time zone. It follows the fact: a change to the fact moves it, and a fact not set means no deadline yet. A Return does not move it, nor pause it, since it is a day set outside the case, such as a regulation's, and `reopen-requirement` does not reset it, since it is not counted from the opening. A deadline that moves or is cleared is recorded on the entry that moved it, with the Requirement, the new deadline, and the old one, and the entry's sentence says so: "Budget review is now due on 30 September 2026, not 31 August 2026."; "Budget review no longer has a deadline." A deadline counted from the opening can move within a day, so it is named with its time: "Budget review is now due on 4 May 2026, 15:00 UTC, not 4 May 2026, 10:00 UTC." Overdue holds while the Requirement is open, blocked, or needs reconfirmation, once it has opened. It is flagged and emitted, never enforced. A deadline set or moved into the past is flagged at once, and a Requirement that becomes overdue by a command, a Return or a reconfirmation past its deadline included, is told so as if its deadline had just passed. Escalation (Phase 2) adds the people its policy names to those asked, `afterHours` after the deadline passes, while the Requirement is still to be worked. It changes no status and writes no history entry. It adds only people its Requirement does not already ask, so no one is asked twice. Those it adds are eligible, as any Assignment makes its assignee, and decide under separation of duties. It needs a deadline, and a reset deadline resets it. A Requirement satisfied by `all` cannot escalate, since it asks a decision of each person it names and no one an escalation adds could stand in for one.

**Reminders** are three numbers and a cap, as DocuSign sets them: a Process's own, else its Organization's default, else the deployment's (first after 1 business day, every 2, a warning 1 before the deadline, at most 5). Each open Assignment is reminded at 09:00 in the Organization's calendar on the `firstAfterDays`th working day after the day it opened, then every `everyDays` working days, and, with a deadline, warned at 09:00 `warnBeforeDays` working days before the day it falls due, which replaces the reminders from that day on; never at or after the deadline, when the overdue notice and the escalation take over, and at most `max` times, the warning kept under the cap. Without a deadline, reminders run to the cap, so no review waits unseen. Each reminder fires as a durable job that reads the evaluation when it runs, sends nothing once the Assignment has closed, its Requirement is blocked, decided, or overdue, or the case has ended, and waits for its new time when a deadline moved. A chain a block or a deadline stopped starts again: an entry that moves an open Requirement's deadline, a recompute onto the Organization's calendar included, or lets a blocked one wait on its people again, as a Return satisfied does, queues each open Assignment's next reminder after now, and the Assignment's `reminded_at` keeps any reminder from going out twice. Each one sent is a notice, `reminder` or for the warning `due_soon`, through the inbox and email at once, kept unread by viewing the case as an overdue notice is ([ADR 0012](adr/0012-inbox-personal-notification-state.md)); is counted on the Assignment (`reminders_sent` of `reminders_max`, the cap in force when it opened), which the Case page shows ("Reminded 2 of 5 times."); and is recorded as the case event `assignment.reminded`. A reminder, like a deadline, never decides: nothing is approved, rejected, or voided on a timeout. A Process's reminders read "Reminders now come first after 1 business day, then every 2 business days, with a warning 1 business day before the deadline, at most 5 to each assignment." in a version's changes, and "Reminders now follow the organization's default." when they are removed.

**Opening day** (Phase 2). A Requirement with `opensFrom` opens on the day it names, counted from a date Attribute as `deadlineFrom` counts, from that day's first instant, midnight UTC; one that adds no time opens on the fact's own day. Until then it is blocked, one more reason beside its dependencies, its Stage, and its pending Returns, so no one is asked, no link is sent, and no notice goes, and its sentence names the day: "Quarter 2 reports waits for 1 October 2026." A fact not set holds nothing back, as it sets no deadline, and a change to the fact before the opening moves the day. The opening is history: a timer of kind `opens`, the `reevaluate-case` job with no Attribute changed, runs a re-evaluation that opens the Requirement and records it on its entry, "Quarter 2 reports opened.", and, as any command does, opens the Assignments and sends their notices, minting the links then; a deadline in hours counts from it. A Requirement opens once. After its opening, a change to the fact moves only its deadline, and a migration that adds `opensFrom` holds only the Requirements that have not opened. A day holds no Requirement back the way a dependency does: one waiting only for its day may be waived or removed, so a subaward ended early can drop the quarters still to come, and one waived before its day has not opened, so reopened before the day it waits for it again, and after the day it opens then. A Case started on or after the day opens the Requirement at start, and a command after the day opens it if the timer has not yet run, so a second timer finds it open and writes nothing. While it waits, a deadline counted from a fact is known and reads on its page, but the Requirement is neither overdue nor escalated until it opens. A Requirement that opens after it is due is overdue on its first day, so verification refuses one whose opening and deadline count from the same Attribute when, counted from any of a fixed set of days, the opening comes after the deadline's day (`opens-after-deadline`): the first, the 28th, and the last day of months of 28, 29, 30, and 31 days, in a leap year and not, the days where the calendar counts differently. An opening and a deadline counted from different Attributes are not compared, since their order depends on the values.

**Returns.** A Return reopens the Requirements it names and supersedes their Decisions; the returning Requirement stays open but is blocked until each named Requirement is satisfied or waived again, or stops applying. A Return that names a waived Requirement lifts the waiver; one that names a Requirement that does not apply changes nothing.

**Discretionary Requirements** exist on a Case only once added by command. A Role its `plannableBy` (Phase 2) names may add one by its id, as a holder of `project.route` may; a Requirement written inline for one Case needs `project.route`. A Milestone that lists one counts it as not applicable until then. A Requirement added by command blocks every final Milestone and `close-case` until it is satisfied, waived, or withdrawn.

**Separation of duties.** `distinctFrom` bars from deciding a Requirement whoever decided the Requirements it names, and `distinctFromSubmitter` bars the person who submitted the case: the Member an App filed it for (`requested_for`), else the Actor who started it, by `start-case`; the App that filed it is not bound (DECISIONS.md, An App that files a case is not its submitter). Both bar a delegate and the Actor acted for alike, and a barred person is left out of `eligible` and is never asked: "Riley Requester cannot decide Approval because they submitted the case." A barred person cannot waive, remove, or override the veto on the Requirement either, except an Organization owner, whose bypass is recorded on the entry and audited (`separation.bypassed`; [Case model](case-model.md), Authority). Separation from the submitter is on by default, as GitHub keeps an author from approving their own change and Ramp keeps a requester from approving their own spend: every review and approval the process editor adds carries it, every shipped template's does, and verification warns on a review or approval without it (`sod-submitter`). A template whose reviewers might start its cases, the subaward and single audit templates, asks "Who reviews?" on its row before it is enabled, so a second person is given the reviewing Role before the first case. Turning it off is an Organization owner's act: `save-process-version` refuses anyone without `org.manage` a version that lets the submitter decide a review or approval that, in the version it replaces, did not exist, was not a review or approval, or had the rule (`separation-owner-only`: "Only an organization owner can let the person who submitted a case decide Approval."), and records each one the owner saves in the audit log (`separation.turned_off`). A version that keeps a rule already off turns nothing off, so anyone who may save the Process may save it. A preview of a case not yet started has no submitter.

**Fallback (wave 5).** When separation of duties bars someone the Requirement asks and leaves fewer able to decide it than it needs (one under `any`, `n` under `atLeast`), as when the submitter was the only person holding the approver's Role, the people its `fallback` names are asked too, as Ramp routes a step whose submitter was its only approver to a fallback approver or group: they join `eligible`, the Requirement waits on them, a pool Assignment opens on the fallback's Role (or one per named Member) marked `via: "fallback"`, and each is told "Approval is waiting on you, since no one else may decide it."; the Case page tells them "You are asked because separation of duties leaves no one else to decide this." The fallback is bound by the same rules: anyone it names whom separation of duties bars stays barred, so the submitter is never asked through it. It asks no one while enough people remain able, or when no one was barred (a Role nobody holds is unstaffed, not separated, and the Requirement says "No one is currently able to act on" it as before). Without a fallback nothing changes: the Requirement waits until someone else is given the Role, or an Organization owner acts past the rule. The definition's sentence says it: "an approval by anyone with the Approver role, by someone other than whoever submitted the case, asking anyone with the Finance lead role when separation of duties leaves no one to decide it". Ramp defaults its fallback to all administrators; OfRecord has no silent default (owner decision 2026-10-14), since its administrators are not its deciders: verification warns on every review or approval that separation of duties could leave with no one to decide it and that names no fallback (`fallback-missing`: "Approval could be left with no one to decide it, if separation of duties bars everyone it asks. Name who decides then."), template setup asks for one by name beside "Who reviews?" ("If no one else may decide", a Role, which `enable-template` takes as `fallback_role` and sets on each such review or approval but one that Role already decides), and the process editor offers it as "If no one else may decide", a Role, on a review or approval kept apart from someone.

**Cites** records the Policy versions in force at the decision; the decider does not supply them.

**Checks** (A) are typed questions a model answers about what is submitted; their meaning, the three settings, and the asks of a Return are in [Assisted submission](assisted-submission.md). A Check never changes applicability or satisfaction. A Check set to `decide` may satisfy a submission or acknowledgement Requirement through the `decide` command, as its own Actor; on a review or approval it is refused.

**Reason** is required on `add-requirement`, `remove-requirement`, `waive-requirement`, `reopen-requirement`, `override-veto`, `close-case`, and `reopen-case`. Rationale on a Decision is optional for `satisfies` and `satisfies_with_condition`, whose Condition's text is required instead (`condition-required`: "Approve with conditions on Legal review needs a condition.") and refused on any other Outcome (`condition-unexpected`: "Approve on Legal review takes no condition."); it is required for `returns`, `rejects`, and `vetoes`.

## Example: purchase request

```json
{
  "schemaVersion": 2,
  "name": "Purchase request",
  "intake": "purchase-request",
  "requirements": [
    { "id": "documents", "name": "Quote", "kind": "submission",
      "satisfiedBy": { "any": true }, "assignment": { "role": "Requester" },
      "requires": { "documents": [{ "type": "quote" }, { "type": "justification", "min": 0 }] } },
    { "id": "budget", "name": "Budget review", "kind": "review",
      "dependsOn": ["documents"],
      "satisfiedBy": { "any": true }, "assignment": { "role": "Finance" },
      "distinctFromSubmitter": true, "cites": ["procurement-policy"], "deadlineHours": 72 },
    { "id": "legal", "name": "Legal review", "kind": "review", "enforcement": "mandatory",
      "appliesWhen": { "all": [{ "attribute": "amount", "is": [{ "op": ">=", "value": 25000 }] }] },
      "dependsOn": ["documents"],
      "satisfiedBy": { "any": true }, "assignment": { "role": "Legal" },
      "distinctFromSubmitter": true, "cites": ["procurement-policy"], "deadlineBusinessDays": 5 },
    { "id": "approval", "name": "Approval", "kind": "approval",
      "dependsOn": ["reviewed"],
      "satisfiedBy": { "any": true }, "assignment": { "role": "Approver" },
      "distinctFrom": ["documents"], "distinctFromSubmitter": true, "cites": ["delegation-of-authority"],
      "deadlineBusinessDays": 10,
      "outcomes": [
        { "name": "Approve", "effect": "satisfies" },
        { "name": "Return", "effect": "returns", "returns": ["documents"] },
        { "name": "Reject", "effect": "rejects" }
      ] }
  ],
  "stages": [
    { "id": "review", "name": "Review", "requirements": ["documents", "budget", "legal"], "completesAt": "reviewed" },
    { "id": "decision", "name": "Decision", "requirements": ["approval"], "entersWhen": "reviewed", "completesAt": "approved" }
  ],
  "milestones": [
    { "id": "reviewed", "name": "Reviewed", "requires": ["documents", "budget", "legal"] },
    { "id": "approved", "name": "Approved", "requires": ["approval"], "final": "approved" }
  ]
}
```

Removing `legal` from `reviewed` yields: "A case can reach the Approved milestone without Legal review, which is marked as mandatory."

The template that installs this process (`packages/service/src/templates/purchase-request.ts`) gives its Object the Attributes Item, Amount, Vendor, Urgent, and Category, and its intake form asks Item first, required: what is being bought names each request, the Object's naming Attribute from the moment it is made (wave 7, OWN-4; [Data model](data-model.md), `objects.title_attribute_id`).

## Verification

Runs on `check-process` and `save-process-version`; blocking findings prevent saving. Only `message` is shown; `requirementIds`, `milestoneIds`, and `checkIds` (A) point a finding at its part. `code` is one of `findingCodes`, an open enum (docs/api-surface.md, Open enums), so a reader takes a code it does not know as `unknown`; a shipped code is never removed, since a saved version's stored report is read with it. Both also render each requirement, stage, milestone, and rule table (2) in one sentence (`sentences`, by id), which a saved version keeps as rendered then: "Legal review: a review by anyone with the Legal role, after Quote, when Amount is at least 25,000, under Procurement policy, mandatory." Composed applicability reads "when Amount is at least 25,000 or Vendor is new": a part joined otherwise than its parent is grouped, "both" or "either" before two items and "all of" or "one of" before more ("when both Amount is at least 25,000 and Vendor is new, or Urgent is yes"); `not` is said by negating each test inside it ("Amount is not at least 25,000"); a range is one phrase, an open end of days said as the closed day beside it ("from 2 May 2026 to 31 May 2026") and of numbers marked ("from 0 (not included) to 25,000"); and a table test is named by its table ("Vendor risk is high"). A rule table reads "Vendor risk: a rule table giving Risk from Amount and Vendor by the first rule that matches, or standard when none matches.", its hit policy named as "the one rule that matches", "the rules that match, which must agree", or "every rule that matches". A deadline from a fact reads "due 6 months after Audit accepted", one with `monthEnd` "due 9 months after Fiscal year end, from month end to month end", and one with `nextBusinessDay` ends ", or the next business day"; a Case's deadline sentence names the day it reaches and leaves the month-end clause out. A deadline in business days reads "due within 3 business days", and a Case's sentence names its last day alone: "It is due on 19 October 2026." Separation of duties reads "by someone other than whoever submitted the case or decided Quote". An outcome the Requirement sets that does more than complete it ends its sentence after a semicolon, so what a decision can do is read without opening Outcomes (wave 7, authoring A21): one that rejects, "…, due within 10 business days; Reject rejects the case."; a veto, which blocks every Milestone requiring the Requirement until an override or reopen supersedes it and leaves the case open, "…; Withdraw blocks the Approved milestone until overridden", or "Withdraw vetoes it until overridden" where no Milestone requires it. An escalation reads "escalated to anyone with the Finance lead role 36 hours after it is overdue", and in days when its hours are whole days: "escalated to anyone with the Finance director role 30 days after it is overdue". A Party's people read "a submission by the people invited for Subrecipient". The dependency graph has edges Requirement → Requirement and Requirement → Milestone from `dependsOn`, Milestone → Requirement from `requires`, and Requirement → entry Milestone for Stage members; any cycle is blocking.

| Code | Level | Condition | Message |
|---|---|---|---|
| `dependency-cycle` | blocking | a cycle in the graph above | "{a} and {b} each wait for the other."; for a cycle of one, "{a} waits for itself." |
| `unknown-reference` | blocking | a named Requirement, Milestone, Stage, table, Role, Form, Policy, Attribute, Party, Member, or document type does not exist, a deadline's or an opening day's fact, an escalation's Role, Members, or Party, a table's inputs and Policies, and a Condition's Milestone, owner, verifier, and escalation included (2) | "{item} refers to {name}, which does not exist."; for a Stage's milestone to complete at, "The {stage} stage completes at a milestone that does not exist." A Form or Policy that exists but is archived (wave 7, review B1) is said so: "{item} refers to {slug}, which is archived. Restore it first." |
| `unsatisfiable` | blocking | `atLeast` exceeds the designated count (checkable for `members`, and above 1 for `app`, "it asks for 2 decisions but names one app"); `all` without `members`; empty assignment, or an escalation that names no one (2), "its escalation asks no one"; (wave 7) where the intake Form's fields are known, a `partyAttribute` of the Record that nothing fills when a case starts (below), so the step asks no one, on a step that is on every case (not added only when needed) and whose condition does not already need the party set, which `never-applies` says | "{requirement} can never be satisfied: {reason}."; for the party, "{requirement} asks the people invited for {attribute}, but no case starts with {attribute}: {intake form} does not save an answer to it, and it has no default. So no one is asked unless someone sets {attribute} by hand." |
| `never-applies` | wave 7, blocking | a Requirement's applicability that no facts meet, judged by the sweep below, pointing at each Milestone that requires it too (it replaced `unreachable-milestone`, so the cause is said once); or, where the intake Form's fields are known, on a step that is on every case (not added only when needed, which is added once its facts may be set), one that no facts meet while every Attribute of the Record it reads that nothing fills when a case starts is not set (below), naming only the facts that alone would let it apply, or all of them when none alone does. Not said where the condition names an Attribute or table that does not exist, or a literal of the wrong type, which its own finding says. Blocking, not a warning: a warning neither stops a save nor asks to be acknowledged, so the editor would still say "You can save now." over a step every case skips, which is principle 2's silent skip; it matches `check-no-input` and `unknown-reference`, and the author can always ask for the fact on the intake Form (a caller of the API sends it as `intake_values`, not as a Record value), give it a default, write the condition so it applies until someone says otherwise, or make the step added only when needed. A Requirement added to a running Case is told only the first, since that Case's facts may already be set. `save-form-version` refuses a version of an intake Form that would give a current Process this finding, or the party's `unsatisfiable`, that its current fields do not (`form-in-use`, "{process} takes this form in, so this version is refused. {finding}") | "{requirement} applies when {sentence}, which no case can meet, so it never applies."; for facts nothing fills, "{requirement} applies when {sentence}, but no case starts with {attributes}: {intake form} does not save an answer to it, and it has no default. So every case skips {requirement} unless someone sets {attributes} by hand.", "saves an answer to neither, and neither has a default" for two and "saves an answer to none of them, and none has a default" for more |
| `set-on-case` | wave 7, warning | where the intake Form's fields are known, a step on every case whose condition the Record's facts let apply but that holds only once a fact of the Process's own, which nothing fills at the start and someone sets on the case by hand (`set-fact`), is set, naming those facts as `never-applies` names its own; or a `partyAttribute` of the Process's own. A warning, not a block, while the owner decides (DECISIONS.md) | "{requirement} applies only once someone sets {attributes} on the case."; for the party, "{requirement} asks the people invited for {attribute}, so it asks no one until someone sets {attribute} on the case." |
| `mandatory-bypass` | blocking | a final `approved` Milestone does not require a `mandatory` or `strict` Requirement that is not discretionary, directly or through its listed Requirements' dependencies | "A case can reach the {milestone} milestone without {requirement}, which is marked as {enforcement}." |
| `opens-after-end` | wave 7, warning | a Requirement waits, directly or through other Requirements and Milestones, for a final Milestone or for everything one requires, so reaching it ends the case before the Requirement opens (authoring review B1). A warning, since conditions may skip the Milestone; the process editor makes a step added after a stage's last steps required by the Milestones that required those steps, so it does not arise from Add step | "Manager approval opens only after the Approved milestone, which ends the case, so it is never asked. Make the Approved milestone require it too." |
| `no-final` | blocking | no Milestone is final and no Outcome rejects | "No milestone or outcome ends the case." |
| `never-satisfies` | blocking | no Outcome has effect `satisfies` or `satisfies_with_condition` | "{requirement} has no outcome that satisfies it." |
| `non-human-judgement` | 2, blocking | `app` on a review or approval (wave 5); `agent` or `automation` once Phase 3 names one, which the schema refuses until then | "{requirement} is {a kind}, so it must be decided by a person." |
| `party-attribute-judgement` | 2, blocking | `partyAttribute` on a review or approval | "{requirement} is {a kind}, so it cannot ask the people invited for {attribute}." |
| `party-attribute-not-party` | 2, blocking | `partyAttribute` names an Attribute that is not a reference to a Party Record | "{requirement} asks the people invited for {attribute}, but {attribute} does not name a party." |
| `party-attribute-verifier` | 2, blocking | `partyAttribute` as a Condition's verifier | "{outcome} on {requirement} has the people invited for {attribute} verify its condition, which someone in the organization must do." |
| `party-attribute-satisfaction` | 2, blocking | `partyAttribute` with `satisfiedBy` other than `any` | "{requirement} asks the people invited for {attribute}, so one of them must be enough to satisfy it." |
| `party-attribute-sign-in` | 2, blocking | `partyAttribute` with `requireSignIn` | "{requirement} requires sign-in, which the people invited for {attribute} never do." |
| `completed-by-authored` | wave 7, blocking | `completedBy` in an authored definition | "{requirement} is completed by setting an access code, which only OfRecord asks for." |
| `access-code-not-party` | wave 7, blocking | `requireAccessCode` on a Requirement whose assignment is not `{ partyAttribute }` | "{requirement} asks for an access code, which only the people invited for a party enter." |
| `party-attribute-held-check` | 2, blocking | `partyAttribute` with a Check at `require` or `decide` on the Requirement or a document type it asks for, since the participant's page shows no Check | "{requirement} asks the people invited for {attribute}, who see no checks, so {check} may only advise." |
| `party-attribute-escalation` | 2, blocking | `partyAttribute` in `escalation.to` | "{requirement} escalates to the people invited for {attribute}, but an escalation asks someone in the organization." |
| `condition-missing` | 2, blocking | an Outcome with effect `satisfies_with_condition` carries no `condition` | "{outcome} on {requirement} sets a condition but says nothing about it." |
| `condition-unused` | 2, warning | an Outcome of another effect carries a `condition` | "{outcome} on {requirement} carries a condition it never sets." |
| `duplicate-document-role` | blocking | two document entries on one Requirement share a role, or share a type with no role | "{requirement} asks for {role or type} twice without telling them apart." |
| `sod-self-reference` | blocking | `distinctFrom` names itself | "{requirement} cannot require a different decider from itself." |
| `sod-unordered` | warning | `distinctFrom` names a Requirement that may not be decided first | "{requirement} must be decided by someone other than the decider of {other}, but {other} may not be decided first." |
| `sod-submitter` | warning | a `review` or `approval` without `distinctFromSubmitter` | "{requirement} could be decided by the person who submitted the case." |
| `fallback-missing` | warning | a `review` or `approval` with `distinctFrom` or `distinctFromSubmitter` and no `fallback`, whose people the check did not count (below) | "{requirement} could be left with no one to decide it, if separation of duties bars everyone it asks. Name who decides then." |
| `few-eligible` | warning | (wave 7, AU-8) where the check reads today's members (`check-process`, a save): a `review` or `approval` asked of a Role or of named people, with no `fallback`, whose people, less those separation of duties may keep apart (the submitter, where one of them may start a case; a partner's deciders, where they may be among them), are fewer than the decisions it needs; it replaces `fallback-missing`, and a requirement with enough people today has the standing `fallback-unnamed` note instead | "As of {day}, {1 person holds / no one holds} {role} in this project, and {requirement} needs {n decisions} by someone other than {the person who submitted the case and the decider of {other}}, so it may be left with no one to decide it. Name who decides then." |
| `fallback-under-all` | blocking | a `fallback` under `satisfiedBy.all` | "{requirement} names a fallback, but asks everyone it names, so no one the fallback adds can decide it." |
| `fallback-to-same` | warning | a `fallback` that names the people the assignment does | "{requirement} falls back to the people it already asks." |
| `fallback-without-separation` | warning | a `fallback` on a Requirement with neither `distinctFrom` nor `distinctFromSubmitter` | "{requirement} names a fallback, but no rule of separation of duties can leave it without someone to decide it, so the fallback is never asked." |
| `party-attribute-fallback` | 2, blocking | a `fallback` that names a Party's people | "{requirement} falls back to the people invited for {attribute}, but a fallback asks someone in the organization." |
| `fallback-unnamed` | ok | (wave 7, review S8) where membership is read: a separated `review` or `approval` with no `fallback` that enough people could decide today; the standing note, since who holds a role changes after the version is saved | "{requirement} names no fallback: if {no one holds / fewer than n people hold} {role} in this project, it may be left with no one to decide it." |
| `sod-unverified` | ok | any `distinctFrom` or `distinctFromSubmitter` the check could not count against today's members (a Party's people, an App, or no membership read) | "Separation of duties is enforced when each decision is made. Whether enough eligible people exist is not verified." |
| `milestone-requires-discretionary` | warning | a Milestone requires a discretionary Requirement | "The {milestone} milestone requires {requirement}, which is added only when needed." |
| `plannable-not-discretionary` | 2, warning | `plannableBy` on a Requirement that is not discretionary | "{requirement} names who may add it, but it is not added only when needed." |
| `return-empty` | warning | a `returns` Outcome resolves to no Requirement | "{requirement} has a return outcome that returns nothing." |
| `return-self` | blocking | a `returns` Outcome names its own Requirement | "{requirement} cannot return itself." |
| `stage-membership` | blocking | a Requirement in two Stages | "{requirement} is in more than one stage." |
| `duplicate-id` | blocking | two requirements, two stages, two milestones, two tables (2), or two Checks (A) share an id, or a requirement takes an id a Condition reserves (2), or a requirement, stage, or milestone takes an id an earlier version of the Process gave a part of its kind and the version it is edited from does not have, other than exactly as an earlier version held it (Versioning); a requirement and a milestone may share one | "Two requirements share the id {id}.", and so for stages, milestones, tables, and checks; "{requirement} takes the id {id}, which conditions use."; "{part} takes the id {id}, which an earlier version gave {earlier part}.", or "… gave a different {requirement, stage, or milestone}." when the two share a name, pointing at the requirement or milestone |
| `test-type-mismatch` | blocking | a test literal's type differs from the Attribute's, a `{ date }` literal included, which needs a date or timestamp (2), or an ordered comparison or a range (2) on text or yes/no; in a Requirement's tests or a table's rules (2); or a table test's literal is of no type the table's results and `otherwise` give (2) | "{item} compares {attribute} with {type}, which it is not.", where {item} is the Requirement or the table, {attribute} the Attribute or the table, and {type} is "text", "a number", "yes or no", or "a date" |
| `deadline-fact-type` | 2, blocking | `deadlineFrom.fact` names an Attribute that is not a `date`, or one that holds several values | "{requirement} counts its deadline from {attribute}, which is not a date."; for one that holds several values, "{requirement} counts its deadline from {attribute}, which holds several dates." |
| `deadline-twice` | 2, blocking | more than one of `deadlineHours`, `deadlineBusinessDays`, and `deadlineFrom` | "{requirement} has two deadlines. Keep one." |
| `review-without-deadline` | warning | a `review` or `approval` with no deadline of any kind; a warning, not a block, since some reviews are rightly open-ended | "{requirement} has no deadline, so it can wait forever." |
| `deadline-empty` | 2, blocking | `deadlineFrom` with neither months nor days above 0 | "{requirement} counts its deadline from {attribute} but adds no time to it." |
| `opens-fact-type` | 2, blocking | `opensFrom.fact` names an Attribute that is not a `date`, or one that holds several values | "{requirement} counts its opening day from {attribute}, which is not a date."; for one that holds several values, "{requirement} counts its opening day from {attribute}, which holds several dates." |
| `opens-after-deadline` | 2, blocking | `opensFrom` and `deadlineFrom` count from the same Attribute, and counted from any of the fixed days (Opening day) the opening comes after the deadline's day; days counted from different Attributes are not compared | "{requirement} opens after it is due, so it is overdue the day it opens." |
| `reminder-after-deadline` | warning | the Process's `reminders.firstAfterDays` is not before a Requirement's `deadlineBusinessDays` | "The first reminder comes after {requirement} is already due." |
| `escalation-without-deadline` | 2, blocking | `escalation` on a Requirement, or on a Condition, with no deadline of any kind | "{requirement} escalates after its deadline but has none.", a Condition named "The condition of {outcome} on {requirement}" |
| `escalation-under-all` | 2, blocking | `escalation` on a Requirement satisfied by `all` | "{requirement} escalates, but asks everyone it names, so no one it adds can decide it." |
| `escalation-to-same` | 2, warning | `escalation.to` is the Requirement's own assignment policy | "{requirement} escalates to the people it already asks." |
| `rule-overlap` | 2, blocking | two rules of a `unique` table can both match | "In {table}, rules {i} and {j} can both apply to the same case." |
| `rule-conflict` | 2, blocking | two rules of an `any` table can both match and give different results | "In {table}, rules {i} and {j} can apply to the same case with different results." |
| `rule-unreachable` | 2, blocking | a rule of a `first` table that no case reaches, since the rules before it match every case it matches | "In {table}, rule {i} never applies, because earlier rules apply to every case it matches." |
| `rule-gap` | 2, warning | a table without `otherwise` leaves a combination of its inputs' values that no rule matches; a finding for each, the first ten | "In {table}, no rule applies when {combination}.", the combination said as applicability says it ("Amount is from 25,000 (not included) to 50,000 (not included) and Vendor is new"), and never a value the Attribute cannot hold |
| `mandatory-holds` | ok | enforcement verified | "Every approved case passes {requirement}." |
| `applicability-explained` | ok | any `appliesWhen` | "{requirement} applies when {sentence}, under {policies}." |

The rule checks (Phase 2) try one value from each stretch between the bounds a table's rules and declared values name, a whole number on a rating, none below 0 on a currency or a rating, which hold no such value, and not set, and lists of them for an input that holds several; they explore the table's inputs, not a Case's states, so ADR 0002 holds. `never-applies` tries the Attributes a Requirement's applicability reads, its tables' inputs included, the same way; a day only asked to be set, with no day named, is tried with one day. What a case starts with (wave 7) is what `start-case` writes from the intake Form's current version: the Attributes its fields save to (`attribute`) and those with a default; and, on a Process the single audit watch starts (`project_audit_watches`), the facts the watch fills without a person (`fac_report_id`, `audit_accepted`, `federal_expenditures`, `fac_findings`). An intake Form with no current version is not known, so nothing is said of it. `check-process` answers this set as `starts_with`. `never-applies` holds every other Attribute of the Record the applicability reads at not set; a Process's own Attributes are set on a case by hand, so a condition that holds only once one is set is the warning `set-on-case`. Nothing else fills a fact at the start in the app: a Form a Requirement asks for is Evidence and seeds nothing, a Check reads facts and sets none, and a table's result is computed from its inputs. A fact of the Record set later by hand (`update-record`) or given through the API at `start-case` as a Record value is not counted, so a condition meant for such a fact is written to apply until someone says otherwise, as Single audit follow-up's "Findings on our subaward is not no" does. Past 100,000 combinations a table is taken to have no unreachable rule and names the gaps found, and a Requirement is taken to apply. A `first` table is not checked for unreachable rules when an input that holds several is read twice or tested with `not` in two rules, since those lists then do not stand for every list. A table without `otherwise` is checked for gaps over its declared values, every number and date, yes and no, and each single value of an input that holds several; not set is no gap, and a table with any other input that declares no values is not checked. Neighbouring stretches with the same rules left are one gap; an input any value of which leaves the gap is left out of it; at most the first ten gaps are named.

Verification looks up an Attribute wherever a definition names one: a Requirement's applicability, its deadline's and its opening day's fact, a `partyAttribute` it, its escalation, or a Condition's owner, verifier, or escalation asks (2), a Condition named even on an outcome that never sets it, which then blocks as well as warns, a rule table's inputs (2), and a Check's reads and the fact it compares with (A). One engine function, `attributeReferences`, lists these places for verification and for `archive-attribute`, which refuses to archive an Attribute a current version names in any of them ([API surface](api-surface.md), Data); a Check's reads are said as `check-unknown-input`, the rest as `unknown-reference`.

Each message has a fixture asserting its sentence, and `writing.test.ts` checks every message against the glossary's writing rules. The Check findings (A) are listed in [Assisted submission, Verification](assisted-submission.md#verification); they need the ceiling in force, the adapter's description, each Check's setting in the current version, and its scored figures; the service passes them in with the other references, so verification stays pure.

**Outlines and meeting settings** (wave 6). A `CaptureRule` is `{ id, version, name, when, action }`, `when` one of `{ outside_attendees: true }`, `{ domain }`, `{ process }` (a Process slug), or `{ title_contains }`, and `action` `block`, `confirm`, or `override` (a confirm that asks the person to state everyone consented); the Organization's rules take all three and a Process's only `block` and `confirm`, so a Process only tightens. Every rule is read and the strictest that matches decides; a rule no setting removes blocks capture of anyone outside the Organization until the attorney's review (open question 41). Verification refuses an Outline with no section, two sections with one heading, a `requirement` the definition lacks, or a `facts` slug that is not an Attribute of the Process's Object, each at its path in the engine's sentence, and a `keyFacts` slug that is not one either ("The key fact colour is not an attribute of this object.", `key-fact-unknown`); a `meetings.capture` or `meetings.ai` above the Organization's setting is said as a warning, since the Organization's own setting binds when a Case runs.

**Retention** (wave 6; [ADR 0018](adr/0018-meetings.md), section 8). A retention class says what kind of material something is and how long it is kept, citing the records schedule that allows it: the National Archives and Records Administration's (NARA's) General Records Schedules (GRS), which any federal agency may use, the federal records rules in Title 36 of the Code of Federal Regulations (36 CFR), or the agency's own schedule. A Process names, per class, the citation its schedule gives and, for the two classes the disposal job removes, how many days it waits; a class it leaves out keeps its default (`retentionDefaults` in `packages/schemas/src/records.ts`):

| Class | What it holds | Kept | Default citation |
|---|---|---|---|
| `case_file` | minutes, added transcripts and notes, frozen pages, attached context | as long as the case | the agency's own schedule for the case file |
| `intermediary_transcript` | a transcript not added to the case | until the minutes are sent, or 30 days after the meeting with none | GRS 5.2, item 020: an intermediary record, made only to produce another, destroyed once that one exists |
| `personal_notes` | Your notes, not added | until the writer deletes them, then 30 days | 36 CFR 1222.20(b): notes kept for one's own recollection and not circulated are not records |
| `brief` | a case brief | its writer's until sent, then as long as the case | GRS 5.2, item 020 |
| `page_revision` | a page's revisions before Freeze | as long as the case, so the frozen Version's hash chain can be checked | 36 CFR 1222.12(c): working files are records once circulated or relied on |
| `context_item` | mail, messages, and files linked from other apps | as long as the case; the original stays in its app | the agency's own schedule for the case file |
| `lead` | a search result not attached | never stored | none |

A transcript any of whose segments a reference cites was relied on, so it stays with the Case whatever its class says. The disposal job, its record, and the legal holds that stop it are in [Security](security.md), Retention. Verification refuses a class named twice and `days` on a class kept with the case.

## Versioning

Saving creates version `n+1` and moves the current pointer; new Cases start on it. A save that names the version it was edited from is refused (`process-changed`) when another was saved since, so two authors never overwrite each other unseen. What a version changes from the one before it is said a sentence each, parts matched by id ("Legal review added: a review by anyone with the Legal role.", "The Approved milestone now requires Legal review.", "Budget review is now due within 48 hours, not 72.", "Budget review is now due 9 months after Fiscal year end, not within 72 hours.", "Budget review is now escalated to anyone with the Finance lead role 2 days after it is overdue.", "Budget review no longer escalates.", "Vendor risk added: a rule table giving Risk from Amount and Vendor by the first rule that matches.", "The rules of Vendor risk changed.", "This adds the check Vendor named.", "Quote check moves from advise to require."): `check-process` says it for a draft against the version named as its base, and a save keeps it on the version, rendered against the version it replaced. In-flight Cases are unaffected until `migrate-case`, which previews and applies the difference: Requirements added or removed (over the Case's definition-origin Requirements; command-removed ids are reported, not re-added, and one a version made discretionary, which withdrew it, comes back when a later version requires it), enforcement changes, and Milestone, Stage, and applicability changes, whose effect on reached Milestones the preview names. Checks added, removed, or changed (A) are listed in the preview and change nothing already recorded. Requirement ids are stable across versions so Decisions carry forward, which makes an id a part's identity: a migration matches a Case's Requirements to the newer version by id alone, whatever the versions between them did. So an id names one part for the life of its Process. A requirement, stage, or milestone keeps the id the version it is edited from gives it (the version named as its base, else the current one). An id an earlier version gave a part of its kind that the version it is edited from does not have is taken again only by that part, exactly as an earlier version held it, so a version that restores an earlier one saves; verification refuses any other part under it (`duplicate-id`), since a Case still on the earlier version would carry that part's Decisions onto a different one. It reads the parts of the Process's saved versions, which the service passes in with the other references. A removed part comes back exactly as a version held it, and may change in a later version as any part does; anything else takes a new id, so a Case on a version that held the old part has it removed, its Decisions superseded, and the new one added. The process editor gives a new part an id no version of its Process has held, and a part whose id is refused so, as when Keep my changes bases a draft on a version that removed a part the draft edited, offers Give it a new id, which saves it as a new part. A Requirement whose satisfaction rule tightened (`any` to `atLeast`, a larger `atLeast`, either to `all`, or a larger document or evidence minimum), whose document, Form, or evidence requirements grew, or whose applicability changed, a rule table it reads included, is recorded as migrated, and the impact policy applies to its Decisions as for a fact change. Decisions on a removed Requirement are superseded. The preview names Milestones the migration would reach or lose and whether it would end the Case.
