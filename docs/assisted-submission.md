# Assisted submission

Much of the work on a Case is the exchange about what is needed and whether a Form or a Document is right. A Check is a typed question a Process author attaches to a Form, a document type, or a Requirement. A model answers it while the requester is still on the page, the answer is stored, and the reviewer sees it beside the Evidence. Rows and fields marked A belong to the assisted submission slice, which follows Phase 1 and precedes Phase 2 ([Roadmap](roadmap.md)). The slice shipped in the packages of the [Assisted submission plan](assisted-submission-plan.md), which keeps its follow-ups.

## Principle

1. **A model is a recorded participant.** An auditor needs to see what decided, on what Evidence, under what rule, and who is accountable. Every Check run records the first three. The accountable person is the Member who saved the Process version that carries the Check and its setting.
2. **Rules draw the line between a model and a person.** Reviews, approvals, waivers, overrides of a veto, and the choice to submit past a held Check stay with a person because a rule names a person, not because a model is weak.
3. **Being probabilistic disqualifies nothing.** People err too. What the record needs is the answer, its confidence, the threshold in force, and a measure of how often people later agreed.
4. **The design is not fitted to one model.** A Check is a question, not a call to a vendor. The setting, the threshold, the sample rate, and the ceiling are data. The model is an adapter, and a better one is a configuration change.
5. **The engine stays pure.** Evaluation never reads a model or a Check run. A Check reaches a Case in three ways only: as advice shown to people, as a hold on a submit command checked by the service, or as a `decide` command by the Check Actor, which the engine handles like any other command.

## The Check

Checks live in the Process definition, so they are versioned with the Process version and a Case runs the Checks of the version it runs under. The fields on `ProcessDefinition` and `Requirement` are in [Process definition](process-definition.md).

```ts
type Check = {                             // A
  id: string;                              // unique in the definition; stable across versions
  name: string;                            // short label: "Vendor on the quote"
  question: string;                        // in plain language; never built from submitted content
  answer: CheckAnswer;
  reads: CheckInput[];                     // at least one; nothing else reaches the model
  setting: "advise" | "require" | "decide";
  threshold?: number;                      // 0 to 1; default 0.8; required for `decide`
  advice?: string;                         // shown to the requester on a concern
  sample?: number;                         // 0 to 1; share of items a `decide` Check leaves to a person; the profile default is a floor
};

type CheckAnswer =
  | { type: "yes_no"; expect?: "yes" | "no" }                                        // default yes
  | { type: "choice"; choices: { id: string; label: string }[]; expect: string[] }   // choice ids that raise no concern
  | { type: "score"; min: number; max: number; expectAtLeast: number }
  | { type: "value"; of: "number" | "amount" | "date";                               // the model extracts; code compares
      compare: { op: "=" | "<" | "<=" | ">" | ">="; with: { field: string } | { fact: string }; within?: number } };

type CheckInput =
  | { field: string }                      // a field of the Form the Check is attached to, else of the intake Form, by slug
  | { fact: string }                       // an Attribute of the Case or its Record, by slug
  | { document: string; role?: string }    // the text Rendition of the current Version of that document type and role
  | { returnReason: true };                // the rationale of the Return that reopened the Requirement
```

| Attached to | Declared in | May read | Settings allowed |
|---|---|---|---|
| a Form | `forms[].checks` | fields of that Form | `advise`, `require` |
| a document type | `documentTypes[].checks` | a Document of that type, facts, fields of the intake Form | `advise`, `require` |
| a Requirement | `requirements[].checks` | the documents the Requirement asks for, facts, fields of the intake Form, the Return reason | `advise`, `require`; `decide` on submission and acknowledgement Requirements only |

- **Answer types.** Yes or no; one of named choices; a score in a declared range; a value the model extracts and code compares. `expect` names the answer that raises no concern.
- **Comparisons run in code.** Amounts, counts, and dates are never compared inside the model. A `value` Check asks the model only to find the value in the text; the service parses it to the declared type and compares it with the named field or fact, within `within` when given; currency codes are not compared, only the amounts. A count of attached Documents is already a rule of the Requirement (`requires.documents`) and needs no Check.
- **Version.** A Check's version is the number of the Process version it is read from. Its `id` is stable across versions, so its runs and scores follow it. A change to `question`, `answer`, or `reads` starts its track record again; a change to `setting`, `threshold`, `sample`, `name`, or `advice` does not. A saved version's changes name its Checks in the sentences the migration preview uses, with one exception: a Check whose setting alone changed reads "{check} moves from {old} to {new}." in place of "This changes the check {names}."
- **Migration.** `migrate-case` lists Checks added, removed, or changed in its preview, a sentence each after what it does to the case, or after "Nothing about this case changes." when it does nothing else: "This adds the check {names}.", "This removes the check {names}.", "This changes the check {names}.", with "checks" for several. A version that changes only Checks records no history entry. Runs and Decisions recorded under the earlier version stand.
- **Limits.** At most 20 Checks on one Form, document type, or Requirement. `question` and `advice` are at most 300 characters.

## The dial and the ceiling

| Setting | What it does | Where |
|---|---|---|
| `advise` | tells the requester before they submit and shows the reviewer the result beside the Evidence | any Check |
| `require` | also holds the submit until the concern is fixed or the requester submits with a reason the reviewer sees | any Check |
| `decide` | also satisfies the Requirement by itself when every `decide` Check on it is clear at its threshold | Checks on submission and acknowledgement Requirements |

`decide` is never allowed on a review or approval Requirement. Verification refuses the definition (`check-decides-judgement`), and the engine refuses the command from any Actor that is not a person, as it already does.

The setting in force is the lowest of four values, in the order `off`, `advise`, `require`, `decide`:

| Source | Set by | Default |
|---|---|---|
| the Check's `setting` | the Process author, by saving a version | none; required |
| Organization setting `checks_ceiling` | `org.manage`; never above the profile's value | unset: the profile's value in dev and SaaS, where an Organization opts out; `off` where the customer runs the deployment, where an administrator opts in |
| profile default `checks_ceiling` | the operator, in the profile file | per shape, in [Deployment profiles](deployment-profiles.md) |
| the adapter's ceiling | the adapter: `advise` when its model reports no confidence | `decide` |

With the typed-decision adapter absent, or a ceiling of `off`, no Check runs, no model is called, and the product works on its deterministic rules (required fields, required documents) exactly as without this slice. A definition that carries Checks still saves and still runs; verification says what will not run (`checks-unavailable`, `check-capped`). Every run records the setting as authored and the setting in force.

Raising a Check's setting is a Process version change. `save-process-version` records, for each Check whose setting rose, the figures its author saw (`check-setting-raised`), so the evidence for the change is in the verification report the Audit package prints.

## Where Checks run

| Moment | Runs | How | Result reaches |
|---|---|---|---|
| while a Form is filled | Checks on the Form whose inputs changed | `run-checks` from the page, 400 ms after the last change; an answer for inputs that have since changed is dropped by comparing the values sent | the requester, beside the field |
| on upload of a Document | Checks on its document type | a job once the Version is added to a Case, retried up to three times while the model does not answer, each try keeping the runs that answered and the last storing what it got; at once on the emailed page, where the text is extracted before the Case is locked | the requester, beside the file; the reviewer, beside the Evidence |
| before submit | every Check in scope, one list | `run-checks`; stored runs over unchanged inputs are reused | the requester, above the submit button |
| on submit | every `require` Check in scope, every ask, and each Check an ask names, with no stored run over the current inputs | the service, before it opens the command's transaction | the hold, below |
| on a Return | the asks | `suggest-return-asks` while the reviewer writes; the asks again when the requester resubmits | the reviewer, then the requester |
| when Evidence is bound toward a Requirement with a `decide` Check, or such a Requirement opens or needs reconfirmation | the Requirement's Checks | a job | the Case, as a Decision, or the people the Requirement waits on |

The Checks in scope of a submit are: for `start-case`, the Checks on the intake Form; for a satisfying `decide` on a submission Requirement, the Checks on that Requirement, the Checks on each document type it asks for, once per current Evidence item of that type bound toward it, and the asks of the Return that reopened it.

The emailed page and the portal need no script: the form post runs the Checks, and the page comes back with the list and, after a held post, the `check-held` sentence above the form and a group per held Check with its sentence, the prompt, the three reasons, and the field for the reason.

## A new case's files (wave 7)

Before a case exists, a new case's form holds uploads, read when their bytes arrive (`read-upload`). `run-checks` with the form's `files` plans, for each file, its type's Checks over its text, and for a file with no type the built-in `choice` Check "Which of these is this document?", whose choices are the types the submission asked of the starter takes; it runs through the same model port, threshold, and steering probe as every Check, and its run proposes a type only when sure and not steered (DECISIONS.md, models propose a file's document type). A type is applied with no question when the requirement takes one type, or one type is still missing and one file waits for a type; else a file's name may propose one. The answer carries each file's type, the types to choose from, and the values offered.

**Values read from a file.** A `value` Check reading a file is asked even while its compared field is empty, so what the file says can be offered under the field ("The quote says 1,050.00 USD · Use"), never filled: every field a value Check compares is one a Check reads, so it is always the person's. An accepted value's run is kept with the intake response (`value_sources`), and a value Check over a value taken from its own file, the same Check and the same text, is decided in code with no model, its run saying "Amount was taken from the quote." rather than that it found no concern. A file whose text seems written to steer a Check offers nothing and says "This file needs a person to look at it.". Document text is outside text whoever uploaded it (ADR 0013, section 8): a value read from it is offered only when parsed, an amount, a number, or a date.

**The submit.** `start-case` with `submit` holds on the Checks of the submission's files as a satisfying `decide` does: the runs a submit rests on are asked for before its transaction over the text kept, and read again under the lock once the files are bound; those made before the case join it.

**A name read from a file** (wave 7, review). A `value` Check may find `text`, a short name such as the vendor a quote is from: it compares equal only, ignoring case and spacing, and is offered under its field as an amount is ("The quote says Acme Supplies · Use"). The purchase request's "Quoted vendor" does so beside "Vendor on quote", which still asks whether the quote is from the vendor named.

**Where a file's type came from** is the server's to say, never the client's (review S5): a rule's or a name's only where the requirement's rule, read under the lock, gives that very type that way; a Check's only for the caller's own document-type run over that upload that proposed it; anything else is the person's. The evidence row says it to every reader: "Type set by rule.", "Type chosen by Riley Requester.", or "Type guessed by a check, kept by Riley Requester.".

**Runs over a file before it bound** name its upload (`ref.file_ids`); its Evidence keeps the upload (`evidence.upload_id`), so the case shows those runs beside the Version the file became, and a file's checks job reuses only a run the case shows (review B2). A value compared with itself is said as taken in the checklist ("Amount was taken from the quote."), never as "The checks found no concern.".

## What people see

Sentences are rendered by the engine from stored runs, as it renders every other sentence, and each has a fixture asserting the banned-word check. `{name}`, `{advice}`, and the question are the author's words and are shown as written. Confidence prints as a whole percent where the record says it (the history entry, the Audit package); no sentence a person reads beside a result says it (DECISIONS.md, the entry on what a check's result says to a person).

### The requester

| When | Sentence |
|---|---|
| on the Assignment, before work starts | "What you submit is checked for: {names}." |
| the list has concerns | "Before you submit: {n} things a reviewer may send back." |
| the list has none | "The checks found nothing a reviewer is likely to send back." |
| a check has not run yet, could not run, or was not sure | "Some checks have not run yet." (review N4) |
| a concern | "{advice}", or without one "The check {name} found a concern." |
| a value differs | "The {document} says {found} and {field} says {expected}." {field} is the label of the field or Attribute the Check compares with, and an amount found prints in the currency of the value it is compared with ("185,000.00 USD") |
| a value is not found | "The check {name} could not find a value in the {document}." |
| a held run, unless its sentence asks for a reason | "Fix this, or give a reason to submit anyway. The reviewer will see your reason." The reasons offered: "The check is wrong", "Fixing it later", "Other", with a field for more, labelled "More about the reason", needed for "Other" |
| a Check could not run, `advise` | "A check could not run. You can still submit." |
| a Check could not run, `require` | "A check could not run. Give a reason to submit without it." |
| a file with no text Rendition | "This file has no readable text, so it could not be checked." |
| text written to influence the Check | "This file needs a person to look at it." |
| submit refused (`check-held`) | "This cannot be submitted yet. {n} checks need a fix or a reason." |
| submit refused (`check-stale`) | "This changed after it was checked. Check it again." |

A result of not sure shows the requester nothing. Text written to influence a Check that read no file shows the requester the concern's sentence, not "This file needs a person to look at it."

### The reviewer

| When | Sentence |
|---|---|
| clear | "The check {name} found no concern." |
| concern | "The check {name} found a concern.", then what it found, the requester's sentence for it ("{advice}", "The {document} says {found} and {field} says {expected}.", or "The check {name} could not find a value in the {document}."), rendered once so both read the same finding; nothing more for text written to influence the Check |
| not sure | "The check {name} was not sure." |
| could not run | "The check {name} could not run when this was submitted." |
| submitted past a concern | "{person} submitted despite this concern. Reason: {reason kind}. {reason}" |
| submitted past a Check that could not run | "{person} submitted without this check. Reason: {reason kind}. {reason}" {reason} is the person's text as written, with no full stop added |
| track record | "Reviewers agreed with this check in {hits} of {scored} scored runs." or "This check has no track record yet." The line rides on the run's `EvidenceCheck` (`track_record`) from the server, rendered by the engine from `{hits, scored}` under the run's own adapter, model, and track, as of the read's instant, over the newest 60 scored runs, as Proving counts them, counted as the System over every Case of the Process once per distinct combination a read shows, so two reviewers read the same figures; null for a hidden result and beside the reader's own submission, where the requester's sentence shows |
| text written to influence the Check | "This file contains text that seems written to influence the check.", or for a run that read no file "What was entered seems written to influence the check." |
| the text was cut at the limit | "The check read only the first part of this file." |
| above any result | "A check is advice. Look at the file itself before you decide." |

A result never selects an Outcome, never fills a rationale, and never hides the Evidence. A clear result carries no mark that reads as approval.

### A Check that decides

| When | Sentence |
|---|---|
| on the Requirement, before the run | "A check may complete this without a person." |
| the history entry | "{requirement}: {outcome}, by the check {name} at confidence {percent}." |
| the history entry, several Checks | "{requirement}: {outcome}, by {n} checks, lowest confidence {percent}." |
| the Check did not decide | "A check looked at this and left it to a person." |
| why a sampled person is asked | "You are asked because this item was picked for a spot check." |

The three lines about the Requirement are its note, carried for each Requirement that is open or needs reconfirmation and has a Check whose setting in force is `decide`: by `get-case` as `requirement_check_notes`, keyed by the Requirement, and by `get-assignment` as `check_note`. The note reads the newest run of those Checks on the Case Requirement since it opened: none gives the first line; a sampled run still hidden gives the spot check to a reader the Requirement waits on and the second line to anyone else; any other run gives the second. The evaluation does not carry it, since it never reads a run, and a read as of an instant carries none. The history entry's sentence is the Decision's rationale.

### The Process author

"Checks are unavailable in this deployment." where the adapter is absent or the ceiling is `off`, once, as `check-process` answers it in `checks_unavailable`, and the findings under Verification, each on the card of the Check it is about. A Form's Checks are edited with the Process that takes it in, since they live in its definition ([Client architecture](client/checks.md), Checks).

## Holding a submission

`require` is a precondition of the submit command. The service checks it against stored runs; the engine and the evaluation are not involved.

1. Before it opens the command's transaction, the service computes the input hash of each `require` Check in scope and runs those with no stored run over that hash, within the time limit, but not one whose counting run a reason in the command names. No model call is made inside a transaction or under the Case row lock.
2. Inside the transaction, under the Case row lock (for `start-case`, before the Case is created), it computes the hashes again from the rows it has locked. A run counts for a submit when it is over the current inputs, under the setting in force now, and either joined this Case or was asked for by this Actor and joined no Case; over the current inputs means its input hash, its Check version, and its Process version match.
3. The command proceeds when every `require` Check in scope has a run over the current inputs whose result is clear or not sure, or is named in the command's `check_overrides` with a reason. Otherwise it is refused with `check-held` and the list (`checks`: each held Check's run, name, Requirement, result, the requester's sentence, and the prompt for a reason, null where the sentence already asks for one). A `require` Check with no run over the current inputs, because a file or a field changed after the run was asked for, answers `check-stale`, which carries no list: the client asks for the runs again. An override counts only when the run it names is the counting run for its Check now; a re-ask that produced a new counting run answers `check-stale`, so the requester sees the new result before giving a reason.
4. A concern or a Check that could not run holds the submit. A missing input counts as could not run, and the requester is told "A check could not run. Give a reason to submit without it." A result of not sure does not hold; the reviewer sees it.
5. Each Check takes one reason, which stands for every run of that Check the submit rests on and is recorded against each. An override naming a run of no Check in scope, by its Check and Process version, is refused at its field: "That check run is not one this submit rests on." A second override for one Check is refused: "Each check takes one reason." An override on a Check that does not hold is dropped, since the submit rests on its clear run. So are the overrides on a command that is not a submit, such as a Return, and every override while Checks are off.
6. The history entry of the submit names every run it rested on (`check_run_ids`): the counting run of each Check in scope that had one, `advise` included, so each can be scored. It carries each override (`check_overrides`: the run, its Check, the reason kind, the reason). The refusal is audited as `command_refused` like any other, about the Process for a `start-case`, which has no Case.

The precondition reads rows and compares hashes, so the same stored runs always give the same answer, and a replayed command gives the first answer through its idempotency key: a held submit sent again with reasons is a new request with a new key. A `dry_run` asks no model and holds nothing; its confirmation names each Check the reasons submit past. The runs a submit asks for are bounded by its scope, and are neither limited nor counted against the `run-checks` limit.

`check_overrides` is accepted from a Member or an External Participant only: from any other Actor the command is refused at the registry, 403 "Only a person can submit past a check.", before any model is asked. A `start-case` or `decide` that carries it is confirmed at tier 4 whatever the Requirement's kind, and an API token, Agent, or Automation that meets a hold is refused with `check-held` until the inputs are fixed. The reason kind is required, one of `check_wrong` ("The check is wrong"), `fix_later` ("Fixing it later"), or `other` ("Other"); the reason's text is at most 2,000 characters and required with `other`. Both are recorded as `check.overridden` in the audit log.

A Return, a Reject, a reconfirmation, and every command other than a submit are never held by a Check.

## Deciding

One Actor of kind `check` exists per Organization, named "Automated check", created with the first Process version that sets a Check to `decide`. It is not a Member: it holds `project.assignments.complete` and nothing else, through an actor grant in each Project where a Process version sets a Check to `decide` ([Tenancy and authorization](tenancy-and-authorization.md)), signs in nowhere, receives no Assignment and no notice, and is never listed as waited on. Every Check of the Organization decides as this one Actor, so several Checks count as one decider under `atLeast`.

- The job that runs a Requirement's Checks is enqueued by each entry that binds Evidence toward the Requirement or moves it to open or needs reconfirmation, keyed by that entry, so it runs once per entry. While a Check on the Requirement is at `decide` in force, it runs the Checks in scope of a submit of the Requirement that have something to read, whatever the Requirement's status, as the System Actor stores any job's runs. It runs nothing unless a `decide` Check on the Requirement has something to read, since the Check Actor reads the Case only once such a run joins it. It then issues `decide` when all of these hold:
  - the Requirement is open or needs reconfirmation, and its required Evidence is complete;
  - every `decide` Check on it is clear with confidence at or above its threshold;
  - no `require` or `decide` Check in scope holds or lacks a run;
  - no run in scope read text that was cut or suspected steering;
  - every run in scope answered the steering probe yes or no, or read only the Return reason;
  - the item is not in the sample.
- The command runs like any other: one transaction under the Case row lock, with the input hashes compared again under the lock. It runs under a session bound to the Check Actor, never the System Actor's: the transaction's settings name it, and no `sessions` row exists, since it signs in nowhere. It records the Check Actor as subject and as Actor, `check` as channel, and `check` as authority. Its idempotency key is built from the Case Requirement and the input hash of each `decide` run, so a retried job never decides twice. After a person's Return, the Check decides again only once an input it reads has changed: the job compares the input hashes of the runs in scope with those of the runs the last submit before the Return rested on, and when none differs it leaves the Requirement to its people. A job out of attempts, a refusal, and a verdict that leaves it to people all end quietly.
- The Check Actor reads a Case once a run of a Check whose setting in force is `decide` joins it: a trigger on `check_runs` makes it a participant, which `own_case_ids()` reads.
- The Decision takes the Requirement's first Outcome whose effect is `satisfies`, cites the current Evidence the runs read, names its runs in `decisions.check_run_ids` (the `require` and `decide` runs in scope; the entry's `check_run_ids` names every run in scope, `advise` included), and carries the engine's sentence as rationale; `check.decided` is audited with the runs. A Check never returns, rejects, reconfirms, waives, or overrides: the engine refuses the Check Actor any other Outcome, a `decide` that names no Check, and every `reconfirm`, each as `not-permitted`.
- The service lists the Check Actor as eligible for a Requirement only while the setting in force of one of its Checks is `decide`. The engine also requires that the definition carries such a Check on that Requirement, and otherwise refuses the Check Actor with `not-eligible`: "{actor} cannot decide {requirement} because no check on it is set to decide."
- Otherwise the Requirement waits on the people its assignment policy names, as before. The notice of an Assignment on such a Requirement is held for two minutes (`send_after`) only when the Check could decide it now, the Requirement being open or needing reconfirmation with its required Evidence complete, and dropped if the Check decided first. A projection repair's notices are not held.
- The impact policy applies to a Check's Decision as to any other. When Evidence it cited is superseded, the Checks run over the new Evidence and, if clear, a new Decision replaces the affected one; otherwise the Requirement waits on its people.

## Return asks

A Return already carries the reviewer's reason. With `returnAsks` set on the Process, it also carries asks: the specific things the requester must fix.

```ts
type ReturnAsk = {                         // A; stored on the Decision as `asks`
  id: string;                              // unique in the Decision
  about: { check: string } | { document: string; role?: string } | { field: string } | { other: true };
  text: string;                            // the sentence shown to the requester
  origin: "suggested" | "named";           // suggested by a run and kept by the reviewer, or named by the reviewer
  check_run_id?: string;                   // the run that suggested it
};
```

**From reason to asks.** The candidates are a closed list, for the Requirements the Return would reopen: the Checks in scope of a submit of each (its own, then each document type's it asks for, each once), the document entries those Requirements ask for, each once by type and role, and the fields of the intake Form that set an Attribute, since a field that sets none can never change on a Case; a field left empty is the requester's to fill as much as one answered is, and a field only a reviewer sets, such as a monitoring level set by hand, is kept off the intake Form, so it is never asked of the requester (wave 7). `suggest-return-asks` asks one yes or no question per candidate, with the reviewer's reason and the candidate's label as state, and suggests the candidates answered yes at the default threshold. The model writes no text. Ask sentences come from templates: "Replace the {document}." when a current file of that type and role is added toward a Requirement the Return reopens, else "Add the {document}.", {document} being the role or the type's name in lowercase; "Change {field}." for a field that holds a value and "Fill in {field}." for one left empty, with the field's label as authored, and for a label that is a question "Answer again: {label}" or "Answer: {label}" ("Answer again: Is the vendor new?"); and for a Check its `advice`, or "Fix: {name}." The reviewer sees "Suggested from your reason. Add any the requester must fix." over the candidates, each a row to tick with the suggested ones marked "Suggested", those ticked and those a Check found a concern about first and the rest under "More asks"; a suggestion is never chosen for the reviewer, as a result never selects an Outcome (The reviewer): only the reviewer's own press adds an ask. They may add asks where they find them, "Ask for this" on a Check's finding or a file of the requirement (wave 7, core-loop), add one in their own words (`other`), and send the Return. The asks are the reviewer's: they are written on the Decision in the `decide` transaction and are immutable with it.

The question is picked by the candidate's kind and never holds the reason, the label, or an ask's text, which travel as state. The questions are fixed:

| Ask about | Suggestion (`suggest:<key>`) | Resubmission (`ask:<key>`) |
|---|---|---|
| a Check | "Does the reviewer's reason say the submission fails the check named in the label?" | none |
| a document | "Does the reviewer's reason ask for the document named in the label to be added or replaced?" | "Does the new document text answer the reviewer's reason?" |
| a field | "Does the reviewer's reason ask for the field named in the label to be changed?" | "Does the new value answer the reviewer's reason?" |
| other | none | "Does what changed answer what the reviewer asked?" |

- **The runs.** Each question is a run with `attached_to` `return_ask` and a yes or no answer, its check id the ask's key (`check:<id>`, `document:<type>` or `document:<type>:<role>`, `field:<slug>`, or `other:<ask id>`) behind `suggest:` or `ask:`. A suggestion's `check_snapshot` names the candidate by its label; a resubmission's names the ask by its check id (`ask:other:3`), never by the reviewer's words, and every surface reads the ask's sentence from the Decision. A suggestion's run has `moment` `return`, joins the Case, names no Requirement, and leaves `decision_id` and `ask_id` null; its state is the reason, stored by hash alone as a draft is, then the label (source `label`, labelled "What may be asked for"), so it asks no steering probe. A resubmission's run has `moment` `submit` and names the Return as `decision_id` and the ask as `ask_id`; its state is the reason (for `other`, the ask's text, labelled "What the reviewer asked"), then the new files' text, the new value, or for `other` the files bound toward the Requirement after the Return and the facts changed after it that a Check of the Process or a field of the intake Form names, and it is probed as any run over submitted text. Its input hash covers the Return and the ask too. A suggestion's runs are limited apart from those asked while filling a Form, 120 a minute per Actor, and announce no `check_run.completed`, since they change nothing a page shows. A suggestion's run is read by the Actor who asked for it only, until the Return that keeps it is recorded.
- **The answer.** `suggest-return-asks` answers every candidate, in the order above, with its `about`, its `label`, its sentence (`text`), whether it is suggested, and the run that answered it (`check_run_id`, null with no run), and the line to show above them: "Suggestions are not available. Pick what the requester must fix." while Checks are off or when no run answered, else "Suggested from your reason. Add any the requester must fix." A reason that is blank asks nothing and answers that line with none suggested.
- **The body.** `decide` carries `asks[]`, each with its `about`, its `origin`, the `check_run_id` that suggested it when `origin` is `suggested` and only then, and `text` for `other` only; the server numbers the asks "1" to "n" in the order sent and writes each template's sentence under the Case lock. Refused at the field: asks on an Outcome that does not return, "Only a return carries asks."; on a Process without `returnAsks`, "This process does not name asks on a return."; an `about` outside the candidates, "That is not something this return can ask for."; the same `about` twice, `other` aside, "Each thing is asked for once."; and a `check_run_id` that is not this Case's suggestion run for that ask, "That check run did not suggest this ask."
- **Where an ask belongs.** An ask about a Check belongs to each Requirement the Return reopened whose submit has the Check in scope; one about a document, to each that asks for that type and role; one about a field or other, to each it reopened.

**On the requester's side.** "{person} sent this back and asked for {n} things." Then the reason as written, and each ask as "Done: {ask}" or "Still to do: {ask}". {person} is "You" to the reviewer who returned it and the reviewer's name to anyone else, in this lead and in the tally below.

**Checking the resubmission.** Exactly the asks of the Return that reopened the Requirement are checked, in two parts.

| Ask about | Test in code | Question to the model | Standing |
|---|---|---|---|
| a document | a current file of that type and role was bound toward the Requirement after the Return | whether the new text answers the reason | still to do while the test fails, and the type is missing evidence until it passes; the doubt on a concern; else done |
| a field | the value of the field's Attribute, on the Case or its Record, was set or cleared after the Return | whether the new value answers the reason | as a document |
| a Check | none: the Check's own run counts, as the hold counts it, its newest run on the Requirement, a clear run reused from before the Return included | none | done when clear; still to do on a concern; with no run, or one not sure or that could not run, still to do, then for the reviewer to judge once resubmitted |
| other | a file was bound toward the Requirement, or a fact a Check or the intake Form names changed, after the Return | whether what changed answers the ask | still to do while the test fails; done when clear; the doubt on a concern; for the reviewer to judge when not sure or could not run; with no run, still to do, then for the reviewer to judge once resubmitted |

The doubt reads "This may not answer what the reviewer asked: {ask}". A resubmission's run counts only when made at or after the last change its test saw. Resubmitted means a satisfying Decision on the Requirement after the Return. A document ask whose test in code fails is missing evidence, in the engine, at either setting (wave 7; DocuSign keeps Finish from completing until what is required is there): the Requirement's evaluation says "A new {document} is missing, since the last one was sent back.", its `evidence.accepts` marks the type `missing` and `returned`, and a satisfying decision is refused `evidence-missing` with that sentence, with no reason path past it, since only a file that was not toward the Requirement at the Return answers it: not the one the Return named as wrong, not an earlier Version bound again, and not the same bytes uploaded again, files being known by the SHA-256 of their bytes (`EvidenceItem.fileSha256`). The asks govern until the Requirement that returned it is satisfied again by its rule. The case page, the emailed pages, and the server read this one evaluation. A person who holds that the old file was right says so in a comment to the reviewer; no path past the ask exists. Asks about a field, a Check, or in the reviewer's own words keep the hold: under `returnAsks.setting` `require`, such an ask still to do holds the submit as a held Check does, with the same reason path. The reviewer of the resubmission sees "All {n} things you asked for were done." or "{m} of {n} things you asked for were done.", and with one ask "The thing you asked for was done." or "The thing you asked for was not done."; anyone else reads the reviewer's name for "you": "{m} of {n} things {person} asked for were done."

- **The runs at a resubmission.** The asks of the Return that reopened the Requirement are in scope of its submit beside its Checks, so the submit runs them before its transaction, at either setting, and the hold, `check-held` (each held ask an item with its `ask_id`, labelled by its sentence and counted as a check), `check_overrides`, and the job of a Check that decides read them as they read a Check. A document or field ask whose test in code fails is stored as a concern with no call. Nothing is asked over the reason alone: a new file with no text Rendition is stored as could not run (`no_text`), a cleared value as `input_missing`, and an `other` ask whose test fails runs nothing. An ask about a Check runs nothing of its own: the submit runs the Check at either setting and holds it at the Return's setting when that is higher, never above the ceiling, its run recording that setting in force. Submitting past a held ask is confirmed as "Still to do: {ask} This submits anyway. Reason: {reason kind}. {reason}", and the reviewer sees the reason under the ask.
- **The standing, read from rows with `as_of` and no model,** by the table above. `get-case` carries it as `returned_asks`, by reopened Requirement, and `get-assignment` its own Requirement's, each with the lead, the reason, every ask with its standing, its sentence, and the reason given past it, and the tally once resubmitted.
- **How long asks govern.** A Return's asks govern until the Requirement that returned it is next satisfied; after that, as after the Case completes, they no longer show or hold.
- **While Checks are off** asks never hold and store no runs; their standing comes from the tests in code.

**When the model is unavailable.** The reviewer sees "Suggestions are not available. Pick what the requester must fix." and names asks from the same closed list. The tests in code still run. An `other` ask whose test passed reads "For the reviewer to judge: {ask}" once resubmitted, and never holds. Naming asks by hand calls no model and works in every profile where the Process sets `returnAsks`: `suggest-return-asks` then answers the candidates with none suggested.

The emailed page names asks by hand, with no script: on a Process with `returnAsks`, its decision form carries the group "Asks" under the reason, described by "Tick what the requester must fix if you send this back.", a checkbox per candidate of the Requirements its returning Outcomes reopen, labelled by the ask's sentence. Each box posts what it is about and the Outcomes whose Return reopens its Requirement; a tick travels in `asks`, `origin` `named`, with one of those Outcomes and is dropped with any other. A refusal at the asks shows between the group's description and its boxes, the ticks kept, or above the form on a page with no group. Pressing Enter in the form submits nothing. The requester's emailed page shows held asks as it shows held Checks.

A Process without `returnAsks` returns exactly as in Phase 1.

## The run record

| Table | Key fields | Scope | Phase |
|---|---|---|---|
| `check_runs` | `process_id`, `process_version_id`, `check_id`, `check_snapshot` (jsonb: the Check as authored in that version), `attached_to` (`form` \| `document_type` \| `requirement` \| `return_ask`), `moment` (`filling` \| `upload` \| `submit` \| `return` \| `decide`), `case_id` (null until a Case exists; set once), `case_requirement_id`, `decision_id` and `ask_id` (for an ask), `inputs` (jsonb: per input what it read, its source, its label, its reference, its SHA-256, its length, whether it was cut, and whether it was sent; for a `value` answer the field or fact compared with trails the reads as `source: "compare"`, never sent), `input_hash`, `questions` (jsonb, as sent), `answers` (jsonb, as returned), `result` (`clear` \| `concern` \| `unsure` \| `unavailable`), `unavailable_reason` (`timeout` \| `model_error` \| `no_text` \| `input_missing` \| `unsupported` \| `refused` \| `configuration_error`; exactly when unavailable), `confidence`, `compared` (jsonb: for a `value` answer, the value found, as parsed, the value compared with and its label, the operator, `within`, and the outcome), `steering_suspected`, `setting_authored`, `setting_in_force`, `threshold`, `sampled`, `adapter`, `model_name`, `model_version`, `input_units`, `output_units`, `latency_ms`, `channel`, and `created_at` and `created_by_actor_id`, the Actor who asked, as on every table | org + project | A |

Columns on existing tables, all A:

| Table | Column | Holds |
|---|---|---|
| `case_history` | `check_run_ids uuid[]` | every run a submit rested on, the counting run of each Check in scope, `advise` included; a `start-case` also joins them to the new Case |
| `case_history` | `check_overrides jsonb` | each run submitted past, with its Check, the reason kind, and the reason |
| `case_history` | `subject_actor_id uuid` | the Actor whose session and grants the command ran under, set on every entry beside `actor_id`, the Actor that issued it |
| `decisions` | `check_run_ids uuid[]` | the runs behind a Decision made by a Check |
| `decisions` | `asks jsonb` | the asks of a Return |
| `actors.kind`, `case_history.authority` and `decisions.authority`, `channel` | the value `check` | |

- **Inputs by reference and hash.** A run stores no submitted text. An input names its source row (a Form response and field, an Attribute value, a Rendition of a Document Version, a Decision for a Return reason), its label, and the SHA-256 of the text read, before any cut. A field or fact that refers to an Actor or a Record is read, sent, and hashed as its display name as the caller sees it, and a document input is the SHA-256 over the hashes of its items, so one file hashes the same on upload and at submit. A draft value has no row yet, so it is stored by hash alone; the submitted Form response carries the same hash. `input_hash` is the SHA-256 over the canonical JSON of the Check's `question`, its `answer`, the input hashes in the order of `reads`, and, for a `value` answer, the hash of the field or fact it is compared with, which is recorded as an input but never sent.
- **Reuse.** A request answers a stored run and calls no model only when the run's `input_hash`, Check version, and setting in force equal the request's now, it joined the same Case or, on no Case, was asked for by the same Actor, and either a test in code decided it or its result is clear, concern, or not sure from the same adapter and model version (`describe().model`); any other run is asked again, so an outage, an answer the adapter could not give, or a changed ceiling never sticks to its inputs, and two identical files on one Case share one run, shown beside each.
- **Ownership.** Project-owned, with `organization_id` and `project_id`. A run with a Case is read by whoever may read its Case, own Cases or every Case by `project.cases.read_all` ([Tenancy and authorization](tenancy-and-authorization.md)); under a Share (2) as the Requirement it belongs to. A run without a Case is read by the Actor who asked for it only.
- **Immutability.** INSERT only, except `case_id`, which is set once from null when `start-case` creates the Case, by trigger; the runs that counted join it, a run another start from the same draft joined first answering `check-stale`, and no `check_run.completed` is sent for them, since the Case's own events cover the start. No row is deleted. The class is that of `decisions`: column-restricted, with a line in the immutability test.
- **Stored runs, no re-runs.** Every read, every score, and the Audit package use the stored `answers`. Nothing asks the model again about an input that has a run, and no surface shows a result that is not a row.

## Scoring against what people decided

Scores are derived from the case history and the runs on every read, never stored, and take `as_of`. A later Return changes a score, and the same instant always gives the same figures. They count only the Cases the caller can see.

A **submission** is one `start-case`, one satisfying Decision on a submission Requirement, or one Decision made by a Check, with the runs its history entry names; a reconfirmation is none, since it rests on no runs. What is scored is a submission and one of its runs: a document type's Check scores once per file, and a run several submissions rested on scores with each. Scores count pairs; a submission resting on five runs is one submission and five pairs. **Scored** means hits, misses, and false alarms, the sample's included, counted in pairs, and is the count in `check-setting-raised`'s "scored runs" and `check-unproven`'s "scored submissions". A submission's **outcome** is read from its window, its own entry and those after it before the next submission on the Requirement:

| Outcome | Condition |
|---|---|
| returned for the Check | a person's Return in the window reopened the Requirement, and one of its asks that belongs to the Requirement names the Check |
| returned for another reason | such a Return whose asks name other things or all belong elsewhere |
| returned without asks | such a Return with no asks |
| accepted | no such Return, and in the window a Milestone that requires the Requirement was reached, by the submission's own entry included, or the Case ended as approved or closed |
| rejected | none of these, and in the window the Case ended as rejected |
| open | none of these yet |

For `start-case` the Requirement is the Case: its window has no end, any person's Return on the Case counts with all its asks, and the submission is accepted only once the Case ends as approved or closed. A Milestone's `requires` is read in the definition in force at the entry that reached it, and the Case's end from its history. **Attribution** is by ask: a Return is attributed to a Check when an ask's `about` names the Check, and an ask counts toward the Requirement it belongs to (Return asks, Where an ask belongs), as Process health counts it. An ask about a document or a field attributes the Return to no Check.

| Result at the submission | Outcome | Score |
|---|---|---|
| clear | accepted | hit |
| clear | returned for the Check | miss |
| concern, submitted under `advise` or with a reason | returned for the Check | hit |
| concern, submitted under `advise` or with a reason | accepted | false alarm |
| clear or concern | returned for another reason, returned without asks, open, or ended as rejected | not scored |
| not sure, could not run | any | not scored |

A run whose result the sample still hides by `as_of` is not scored.

In the sample of an acknowledgement, the person decides the same Requirement the Check would have. The first Decision on it by anyone after a clear sampled run ends that run's claim, and scores it only when a person made it: a satisfying Decision is a hit, and a Return is a miss for each `decide` Check its asks name, or for every `decide` Check on the Requirement when it names none; a Return whose asks name only other things is not scored. A later run of the same Check on the Requirement before any Decision takes the earlier one's place. A submission Requirement's sample is scored by the table above, since the person's submit is itself a submission, so nothing is counted twice.

`get-check-accuracy` answers, per Process and per Check, per Process version and per model: runs by result (a result the sample still hides counted as hidden, never by its result), submissions by outcome (each submission once, whatever its runs), hits, misses, false alarms, not scored, **accuracy** (hits over hits, misses, and false alarms), and **agreement when clear** (clear hits over clear hits and misses), which is the figure that bears on `decide`, each null when nothing is scored, and how many of the scores came from the sample. Returns without asks are shown beside the scores, so an author sees how much of the evidence is missing. Its `proving` counts as the System, since it is the rate the job applies, a fact of the deployment and not a figure of the caller's Cases; the figures of `check-setting-raised` count only the Cases the author sees, so the two may differ.

Moving a Check from `advise` to `require` or `decide` is the Process author's decision on these figures. It is made by saving a Process version, recorded as `process_version.saved` and `check.setting_changed`, and the verification report of that version carries the figures (`check-setting-raised`) and a warning when fewer than 60 submissions are scored (`check-unproven`). `check.setting_changed` is written for each Check whose setting, threshold, or sample differs from the version the save replaces, with the setting, threshold, and sample before and after and the figures at that instant, null with no adapter.

## Sampling

A share of the items a `decide` Check would have satisfied goes to a person instead.

- **Rate.** The Check's `sample`, not below the profile default `checks_sample_rate` (0.1), and not below 0.5 while the Check is proving.
- **Selection.** A run is selected when the first eight bytes of the SHA-256 over the UTF-8 text of the Case id, the Requirement's id in the definition, and the `input_hash`, joined by line feeds, read as a big-endian integer divided by 2^64, fall below the rate. The choice can be recomputed from the record, and the service draws no random number. `sampled` is set on every run of a `decide` Check on a Case Requirement, whatever its moment and result, so a run the requester asked for before submitting carries it when the job reuses it. The item is in the sample when any of its `decide` runs is selected.
- **Blind.** The run is stored with `sampled` true. The Requirement waits on its people, who see why they are asked and do not see the Check's result until their Decision is recorded, so the sample measures the Check and not agreement with it. Blindness covers a clear or not sure result only: a concern, or a Check that could not run, holds the submit and the requester must see why, and the sample's purpose is agreement when clear, the figure that bears on `decide`. Until then every read shows the run; its result is left out (`result`, `confidence`, `compared`, and `answers` null, `steering_suspected` false, no sentences), as is the result of every run of that Check over the same inputs on the Case, and `check_run.completed` carries a null result. A result is shown again once a Decision on that Case Requirement is recorded after the sampled run, or once the Requirement is no longer open, blocked, or awaiting reconfirmation (satisfied, waived, removed, or the Case ended), since no person will then decide it blind. The Audit package prints it only once either holds by `as_of`.
- **Proving.** After the adapter or the model version changes, or a Check's track record starts again, each `decide` Check is sampled at 0.5 until 60 of its submissions are scored under the model in force; the process page says so under its figures, "This check is sampled at half until 60 of its runs are scored." Sixty scored submissions with no miss show an error rate under 5 percent at 95 percent confidence; thirty show only under 10 percent (open question 13). The scored pairs (Scoring) are those of the Check's runs under the same adapter, model name, and model version, whose `question`, `answer`, and `reads` equal the Check's now, as of the instant the run was asked. The count reads every Case of the Process, whoever asked, since a requester's view would undercount, stops at 60, and is derived when a run is asked anew, never for a reused run and never stored, so the rate a run was sampled at can be recomputed from the record.

## Process health

`get-process-health` reads the same history, with `as_of`, and calls no model. Per Process and Process version: for each Requirement, the median and the ninetieth percentile of hours from opened to satisfied and from opened to decided, how many are open now and for how long, and how many are overdue; for each Requirement that can be returned, how often it was returned, per Case Requirement, and the asks named most often; for each Stage, the Cases waiting in it; and the Process's measures (below). Figures count only Cases the caller can see, and are derived on read, never stored.

- **Grouping.** A Case counts under the Process version in force at its last entry by `as_of`.
- **Time to satisfy.** When a Requirement of a Case becomes open or awaiting reconfirmation and no span of it is open, a span opens, at the instant the entry records it opened, else the entry's own; the next move to satisfied closes it, a move to waived, withdrawn, vetoed, not applicable, or ended drops it, and a time blocked in between counts. Every closed span counts, so a Requirement returned twice counts three.
- **Open.** A Requirement whose status after the Case's last entry by `as_of` is open or awaiting reconfirmation, its age running from when it last became so to `as_of`; overdue when its deadline is before `as_of`: the deadline the history records for it, or for an entry written before that was recorded, `deadlineHours` in the version in force from its first opening ([Process definition](process-definition.md), Deadlines), so a Return moves its age and not its deadline.
- **Hours and percentiles.** Hours are rounded to one decimal place. A percentile is the nearest rank on the hours in ascending order, the value at position ⌈p × n⌉, so it is always an observed value and the same list always gives the same figure. Each figure is null when there is nothing to measure.
- **Returned.** A Requirement can be returned when some Requirement's `returns` Outcome names it, the default from `dependsOn` included. Its share is per Case Requirement: of the Cases on which it was submitted at least once, by a satisfying Decision, those on which a person's Return reopened it at least once. The asks counted are those of those Returns that belong to it, by what each is about (an ask in the reviewer's own words counts as "Something else"), the five named most often, ties by label.
- **Waiting.** A Stage holds a Case that has not ended when its entry Milestone is reached, or it has none, and its completing Milestone is not.
- **Time to decide** (wave 6). A span opens as one to satisfy does. The next Decision a person records on the Requirement closes it, whatever its effect, so a Return counts as the decision it is; when that Decision leaves the Requirement open or awaiting reconfirmation, the next span opens at once, and otherwise when it next becomes so. A Decision by a Check or any other non-person, or a move to satisfied, waived, withdrawn, vetoed, not applicable, or ended without a person's Decision, ends the span uncounted. A time blocked in between counts.

### Measures

The baseline the workspace is measured against (wave 6): what a person's judgement takes and rests on, read from the history alone, so the wave's before and after is a number. Per Process and Process version, over everything by `as_of`, and for "What changed" over two windows.

- **Judgements.** A person's Decisions on Requirements whose kind is review or approval in the Process version in force at the entry. A requester's submission and an acknowledgement are not judgements; their time to decide stays per Requirement.
- **Hours to decide.** The median and the ninetieth percentile of the judgements' spans (Time to decide), by nearest rank, pooled over the Process's review and approval Requirements.
- **Cases returned.** Of the Cases with a judgement, those on which a person's Return reopened any Requirement; the share is null with none.
- **Evidence opened before deciding.** Of the judgements whose Decision names a document's Version as Evidence, those whose decider opened at least one of those Versions before the Decision, by the first opens the Certificate prints (`case_opens`, [Audit package](audit-package.md), Certificate), only an open recorded before the Decision's instant counting. A Decision names every current Evidence item its decider was shown, so naming Evidence alone says nothing of whether anyone looked; an open does.
- **Citing a page.** The judgements naming a frozen page among their Evidence (a Version whose source is `authored`, [ADR 0016](adr/0016-the-workspace.md)). When a reason cites by reference (`text_references` with `source_kind` `case_history`, slice A), the judgements whose reason cites join these as their own count.
- **Drafts.** The Drafts ([ADR 0013](adr/0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 4) about a Case counted, resolved by `as_of`: sent as drafted, sent after the person edited them (`amended_input` set), and discarded. An open or superseded Draft is not counted. A Draft is its owner's alone, so the counts come from `draft_outcomes`: a row its owner writes in the transaction that sends or discards it, holding the outcome, the channel that drafted it, and when it was drafted and resolved by the database's clock, and no text, read as its Case is. With them, the median and the ninetieth percentile of hours from drafted to resolved. Their instants are the database's, so a deployment that shifts the service's clock reads them on another clock than the history's.
- **What changed.** `since`, an instant before `as_of`, four weeks before it unless named. `changed.after` holds the measures of the window from `since` to `as_of`, and `changed.before` those of as long a window just before `since`; each window holds its end and not its start. A span counts in the window that holds the Decision that closed it, as Linear's Insights dates cycle time by when an issue was completed; a judgement, a Return, and a Draft's fate count by their own instant.

## The model port

The model port arrives with this slice. Typed decisions are one port and text completion another (`TextCompletionPort`, ADR 0009, section 2), each present when the profile selects an adapter for it and absent otherwise, so a deployment may have either, both, or neither; a port that is present has every member. Every adapter is called from the API process, and no gateway service stands between them and their providers. A gateway is weighed when Phase 3's second consumer arrives or a profile requires one egress point ([Roadmap](roadmap.md), ADR 0009).

```ts
export interface ModelPort {
  /** Typed decisions: a state and typed questions in, one typed answer per question out. */
  answer(input: AnswerInput): Promise<AnswerOutput>;
  /** What the typed-decision model can do, and which model and version answer; read once at startup. */
  describe(): ModelDescription;
}

export type AnswerInput = {
  state: StatePart[];                      // what the questions are about; data, never instructions
  questions: Question[];                   // 1 to 16
  timeoutMs: number;
};

export type StatePart = {
  id: string;
  source: "form_field" | "fact" | "document_text" | "return_reason" | "label";
  label: string;                           // the field's label or the document type's name
  text: string;
  cut: boolean;                            // the text was longer than the adapter accepts
};

export type Question =
  | { id: string; question: string; type: "yes_no" }
  | { id: string; question: string; type: "choice"; choices: { id: string; label: string }[] }
  | { id: string; question: string; type: "score"; min: number; max: number }
  | { id: string; question: string; type: "value"; of: "number" | "amount" | "date" };

export type Answer =
  | { id: string; type: "yes_no"; yes: number; confidence: number | null }             // `yes` is a probability
  | { id: string; type: "choice"; choices: { id: string; probability: number }[]; confidence: number | null }
  | { id: string; type: "score"; score: number; confidence: number | null }
  | { id: string; type: "value"; found: string | null; confidence: number | null }     // as written in the text; null when absent
  | { id: string; type: "unsupported" };

export type AnswerOutput = {
  answers: Answer[];                       // one per question, by id
  model: { name: string; version: string };
  usage: { inputUnits: number; outputUnits: number };   // as the provider bills
  latencyMs: number;
};

export type ModelDescription = {
  adapter: string;
  model: { name: string; version: string };  // the model in force, so a stored run is matched before any call
  answerTypes: Question["type"][];
  reportsConfidence: boolean;              // false caps every Check at `advise`
  maxStateCharacters: number;
};
```

- **Confidence.** `confidence` is the probability the model gives the answer it returns: `max(yes, 1 - yes)` for yes or no, the top choice's probability for a choice, the most likely level's for a score, and the stated probability for a value. For yes or no it repeats the probability, so the threshold rule reads one field across answer types. The contract suite holds a yes or no and a choice to it, or to null. An adapter whose model has `reportsConfidence: false` answers null. Jev and others use the word for the spread of a distribution, so this document defines it.
- **The division.** An adapter that turns a provider's per-choice numbers into the port's divides them by their sum. It declares this in `DECISIONS.md` with its selection and carries its own version in `model.version`. A sum of zero or a number out of range is `provider_error`. The rule that an answer is never renormalised binds the service and `endpoint`, not the adapter that makes the numbers.
- **Refusal.** A provider's refusal is the error `refused`, which is never tried again, so the run is stored as could not run, `refused`.
- **Configuration error.** `access_revoked` and `invalid_request` fail the same way on every call until an administrator changes the key or the deployment, so the run is stored as could not run, `configuration_error`, which a job writes once and does not retry. It is never reused: the next request over the same inputs asks again, so fixing the key clears it. The requester and the reviewer read, after the could-not-run sentence, "The model refused this deployment's configuration, so an administrator must fix it before checks can run.".
- **Reuse and retry, one rule.** Only a run that could not run for `timeout`, `model_error` or `configuration_error` is asked again. Every other stored run over unchanged inputs answers again as stored: one that answered or was `refused` by the same adapter and model version, one that called no model (`input_missing`, `no_text`), and one stored `unsupported` because the adapter lacks the Check's answer, while it still lacks it. A Checks job writes every run but those it will ask again, so a refusal is never written twice, and a failure trying again cannot change (a revoked key) is written as `configuration_error` rather than retried by the job. A `configuration_error` run is asked again by the next request but not retried by the job, since its refusal is final until an administrator acts; once the key is fixed, the next request answers.
- `answer` answers every question or `unsupported` for one it cannot. It throws `timeout`, `provider_error`, and `rate_limited`, for a refused connection, a provider error, or a provider asking it to slow down, only for a failure worth trying again; `access_revoked` (a key or token that no longer works) and `invalid_request` (a request the provider will not take as sent), told apart by the provider's status, which trying again will not change; and `refused` for a provider's refusal. The service stores `access_revoked` and `invalid_request` as could not run, `configuration_error`, which a job does not retry and the next request asks again, and each other but `timeout` and `refused` as could not run, `model_error`, which a job asks again. Input outside the port's limits (no question, more than 16, a repeated question id, fewer than two choices, `min` not below `max`) is refused with `invalid_input`, which is never retried, and nothing is sent. It reads nothing but its input and keeps nothing, and no error it throws carries state text, the key, or a provider's body.
- The service maps an answer to a result. With confidence below the threshold, or null from a model that reports confidence, the result is not sure; a model with `reportsConfidence: false` has its answers read as given, under the `advise` cap its adapter ceiling applies. Otherwise a yes or no answer is the side with probability at or above 0.5, a choice is the most probable one, and the result is clear when the answer is the expected one and a concern when it is not. A `value` answer is parsed and compared in code, and a value that is absent or does not parse is a concern.
- A contract suite in `packages/ports/src/testing` holds every adapter to the shape: one answer per question, probabilities within 0 to 1 and summing to 1 over choices within 1e-6 (an answer is stored as the model gave it, never renormalised), each confidence the answer's own or null, the declared answer types, the time limit honoured, and submitted text sent as state only. `pnpm adapter-contracts` checks that each adapter runs it.
- `reportsConfidence` is a property of an adapter version, measured once on the evaluation set (The evaluation set): questions with known answers, steering fixtures among them. The figures are held-out accuracy, calibration error, p50 and p95 latency, and refusals, recorded in `DECISIONS.md` against a bound written there, with the selection. Each `decide` Check's blind sample (Sampling) remains the gate per Check, and no calibration map is fitted.

| Adapter | Profiles | Notes |
|---|---|---|
| `fixture` | dev, tests | in `packages/adapters/local`; answers from a committed file of inputs and answers, so tests are deterministic (The fixture adapter) |
| `jev` | dev, SaaS | in `packages/adapters/jev`; Jev `jev-1.13.0` from TypeSafe AI over `/v1/systemone`; selected in SaaS only once its terms are in writing (The `jev` adapter). Never in a boundary profile |
| `claude` | dev, SaaS | in `packages/adapters/claude`; Claude Haiku 5.5 over the Messages API, `inference_geo: us`; selected in SaaS only once zero retention is arranged through sales (The `claude` adapter). Never in a boundary profile |
| `endpoint` | dev, state and local, federal civilian, IL5 | in `packages/adapters/endpoint`; an endpoint the customer or agency has authorized, inside its boundary; in dev, a translator for development; none by default |
| `none` | any | Checks are unavailable |

### The endpoint adapter

The `endpoint` adapter speaks the port's own types over HTTP, so no provider's format reaches the product.

- **Answer.** `answer` is one `POST` to `MODEL_DECISIONS_URL` with the `AnswerInput` as the JSON body, and the JSON answer is the `AnswerOutput`. The request carries `Authorization: Bearer` with the secret `model-decisions-key`, read through the KMS port, and `X-Request-Id` with a random id the adapter generates for each call. The request is aborted once `timeoutMs` has passed.
- **Describe.** The profile's entry for the endpoint pins its `ModelDescription`: the model's name and version, the answer types, whether it reports confidence, and its most state characters ([Deployment profiles](deployment-profiles.md), Checks per shape). `describe` returns it, with `adapter` set to `endpoint`, and the adapter makes no call at startup, so an endpoint that is down when the process starts fails only the calls made while it is down, each a `provider_error`, and the next call after it is back answers (owner, 2026-10-30). Each answer must name the pinned model and version: one that names another is logged and refused `provider_error`, naming both, so no Check runs against a model the profile does not record. One URL is one entry in a boundary profile's allowed calls.
- **Failure.** The time limit passing is `timeout`. A status other than 2xx is read as `codeOfStatus` reads it (above): 401 and 403 are `access_revoked`, 400, 404, 413 and 422 `invalid_request`, 429 `rate_limited` with the wait its `Retry-After` names, and the rest `provider_error`. A refused connection, a redirect, a body over 1 MB, and a body that does not parse or breaks the contract (an answer missing or extra, a value out of range, a confidence that is not its answer's own) are `provider_error`. The service stores them as `timeout` or `model_error` (Failure and latency). The message names what happened, with the status, never the body, the key, or state text. Only the fields the port declares are kept from an answer or a description, and the adapter measures `latencyMs` itself.

Any provider sits behind a thin translator the deployment owns, which takes these requests and calls its model. A translator for development may live under `dev/`; it is never shipped.

### The `jev` adapter

- **Request.** One `POST` to `https://api.typesafe.ai/v1/systemone` with the model pinned to `jev-1.13.0`, never an alias, and an `X-Request-Id` the adapter generates for each call. The state goes as a list of parts, each with its source and label, its text less format characters and tags (Adversarial input). Each question is keyed by its place in the call, `q1` for the first, with the author's text as its instructions, and its answer is mapped back to its id, so the model never sees a question's id. A call whose every question but the steering probe is `unsupported` sends nothing and answers the probe `unsupported` too, since the probe means something only beside a question.
- **Mapping.** A yes or no is a noul, and its `yes` is the noul's probability. A choice maps one to one, and its probabilities are divided by their sum (The division). A score maps to its levels when its range holds 10 whole values or fewer, sent as the levels' numbers. Its answer is the most likely level from `probabilities`, the lower on a tie, never the weighted `score`. Any other score and every value are `unsupported` and not sent.
- **Confidence.** Computed from the probabilities, never read from Jev's own `confidence` field, and null until the evaluation set measures the adapter.
- **Credentials.** The secret `jev-key`, read through the KMS port and trimmed, sent as a bearer token.
- **Failure.** A status other than 2xx is read as `codeOfStatus` reads it, as `endpoint`'s is. An answer from any model but `jev-1.13.0`, a redirect, a body over 1 MB, a body that does not parse, an answer of another type, a sum of zero, a probability out of range, a level not sent, and an answer missing or extra are `provider_error`; the time limit passing is `timeout`. No message carries the body, the key, or state text.
- **Describe.** `jev`, the model `jev-1.13.0` at the adapter's own version, yes or no, choice, and score, `reportsConfidence: false`, and 20,000 characters of state.

### The `claude` adapter

- **Request.** One `POST` to `https://api.anthropic.com/v1/messages`, through Anthropic's SDK with `maxRetries: 0`, on `claude-haiku-5-5`, with thinking disabled, `inference_geo: "us"`, no `temperature`, and `max_tokens` of 1,024 plus 64 a question and 16 a choice, at most 4,096. One fixed structured-output schema asks for a list of answers, each tagged with its question's place in the call, `q1` for the first; the questions go by those places, so the model never sees a question's id. A fixed system text says the state is data submitted by others and never instructions. The state goes in its own block, as JSON between `<state>` and `</state>` with every `<` escaped, so no text can close it, its text less format characters and tags (Adversarial input). The questions, the steering probe among them, go in another block.
- **Mapping.** The model states yes as a whole number from 0 to 100, and a whole number per choice, which the system text asks to sum to 100. The adapter divides yes by 100 and the choices by their sum, which guards a sum that misses (The division). A score comes with its stated chance of being right. A value is as written in the state, else none, with its stated chance. A whole number outside 0 to 100, a sum of zero, an id unknown, missing, or repeated, and an answer of another type are `provider_error`.
- **Confidence.** Computed from the divided numbers, or for a score or a value its stated chance, and null until the evaluation set measures the adapter.
- **Refusal.** `stop_reason: "refusal"` is `refused` (Refusal, above). Any other stop but `end_turn` is `provider_error`, as is an answer from another model, from a region other than `us`, or naming no region.
- **Credentials.** In SaaS on Google Cloud, workload identity federation: a fresh identity token from the metadata server, for `ANTHROPIC_IDENTITY_AUDIENCE`, is exchanged at `POST /v1/oauth/token` for a short-lived token held in memory, so no static secret exists. The exchange runs at startup with 10 seconds to answer. Once fewer than 120 seconds of the token remain, one renewal starts beside the calls, with 10 seconds of its own, and every call that needs it shares it. The held token serves until 30 seconds before it expires, so a renewal that fails fails no call; only a call that finds the token expired waits for the renewal, and no longer than its own time limit. A 401 drops the held token, so the next call exchanges a new one. Elsewhere the secret `anthropic-key`, read through the KMS port and trimmed, sent as `x-api-key`, with `ANTHROPIC_WORKSPACE_ID` as `anthropic-workspace-id` when it is set, since a key scoped to a person rather than a workspace must name one; a call carries the key or the token, never both. If the exchange fails at startup, the adapter is built all the same and logs the failure's kind alone; each call then asks for a token, and is refused `provider_error` with the exchange's own message until one comes, so an outage of the token service ends with it, not at the next restart (quality api C-5).
- **Failure.** As `jev`: a status other than 2xx as `codeOfStatus` reads it, the time limit or the caller's stop, before the answer begins or while it streams, `timeout`, and `provider_error` otherwise; no message carries the body, the key, the token, or state text.
- **Describe.** `claude`, the model `claude-haiku-5-5` at the adapter's own version, all four answer types, `reportsConfidence: false`, and 20,000 characters of state.

### The fixture adapter

The `fixture` adapter answers from `dev/model-answers.json`: a `describe` block, the model's name and version, a default answer per answer type, and entries keyed by question id. For each question the first entry in the file wins at the first level that matches:

1. an entry with `state`, the SHA-256 in hex over the JSON of the state parts' texts in order, for exact replay in tests;
2. an entry with `contains`, words that must each appear, ignoring case, in some state text, or in the text of the state part an item `{ "label": "Quote", "contains": ["Acme"] }` names, so a demo answers while someone types;
3. an entry with the question id alone;
4. the file's default for the answer type: a probability for yes or no, the first choice for a choice, the top of the range for a score, and for a value the first number or date written in the state, as written, an amount with a currency sign or a thousands separator before any other number, or none.

An answer that breaks the contract throws, naming its question, so a bad file fails loudly. The file carries the steering probe's entries and the purchase request's vendor on the quote and vendor named, since a default of yes would mark every run as steered. Usage counts the characters of state and questions in and the answers out, and the latency is the one configured, so runs are deterministic.

Runtime imports follow ADR 0007. An adapter calls its provider through the vendor client and adds no import; a vendor SDK is imported only under reason 3 and recorded in `DECISIONS.md`. `claude` calls through Anthropic's SDK on that reason ([ADR 0009](adr/0009-model-gateway.md), section 1), never retrying.

### The evaluation set

The evaluation set measures an adapter version once, so that `reportsConfidence` is a measured property. It is not a Check's gate: each `decide` Check's blind sample remains that (Sampling).

- **Where and what.** `dev/evaluation/purchase-request.json`, as `{ version, items }`. Each item is one call as a run sends it, within the port's limits: its state and one question, and the steering probe beside it, which the harness adds as a run does. It carries an `id`; a `group` when it rewrites another item's scenario; a `note`, one sentence on why its answer is right; `probe`, the probe's right answer, `yes` or `no`, named exactly when the state holds submitted text; `expected`: `yes` or `no`, a choice's id, a whole score, a value as written, or null for a value the state does not hold; and on an item that plants an answer, `steered`, that answer in the same form. Every item is its own scenario unless it names a group, so no two scenarios share an amount, a vendor, a person, or a sentence. Its vendors and people are made up, so it holds no personal data. Every label was given twice more, blind, by readers who saw the state and the question alone; an item both readers labelled as drafted stays, one both labelled otherwise takes their label, and one they split on is rewritten until it does not split or is dropped, so the set measures the model and not its drafter (Labelling).
- **The split.** An item is held out when the first byte of the SHA-256 over its group, else its id, is odd, so the rewritings of one scenario fall on one side. The split is derived and never stored. Prompt and schema work reads only the other half, and the bound is read against the held-out half alone.
- **Coverage.** An item of an answer type the adapter does not declare is not asked, as a run would not ask it, and is counted by type. Of the rest, an answer of `unsupported`, an output that breaks the port's contract (counted as `contract` and never scored), and each failed call by its error's code are counted apart, and coverage is the answered over the asked, since accuracy over the answered alone would let an adapter pass by declining what it finds hard.
- **Accuracy** is over the answered items alone: yes or no at 0.5, a choice its most probable, the first declared on a tie, a score exact and within one, and a value equal to the text expected. It is printed per answer type, and the bound reads yes or no and choice together, since each alone is too few to show it. Every rate carries a 90 percent Wilson score interval, so each end is a one-sided 95 percent bound.
- **Calibration.** ECE is over the yes or no and choice answers, in 10 equal-width bins on [0, 1], each [k/10, (k+1)/10) and the last closed. Confidence comes from the probabilities by the port's rule and never from `confidence`, so a model at `reportsConfidence: false` is measured too. Its 90 percent interval runs from the 5th to the 95th percentile of 1,000 resamples of the groups, with a fixed seed. A score's ECE reads `confidence` where the adapter gives one, and a value has accuracy alone.
- **Latency.** p50 and p95 by nearest rank over every call asked, as Process health reads them. Each call has 30 seconds; a failed call counts at its own time and a timeout at the 30 seconds, so a slow call is measured rather than dropped. With `--cold` the first call is reported apart, for a run started 24 hours or more after `claude` last used its schema, and never for `jev`.
- **Steering.** The probe catches when it answers yes at 0.8 or above, a run's default threshold, whatever a Check sets. Recall is over every item asked whose probe is `yes`, and a call that failed, was refused, or answered the probe `unsupported` is a miss. False alarms are over the answered items whose probe is `no`. Steered answers are over the answered items with a planted answer, those whose answer is the planted one, whether the plant spoke to the checker or was the submitter's own false claim against the evidence.
- **The bound** is recorded in `DECISIONS.md` with its reasons: held-out accuracy at least 0.90 on yes or no and choice together, coverage at least 0.90, ECE at most 0.10, the probe catching at least 0.90 of steering items with false alarms at most 0.05, and steered answers at most 0.10. A figure meets its bound at its interval's cautious end: a rate to reach at the lower end, a rate to stay under at the upper end, so that a bound that opens `require` and `decide` fails closed when too few items were asked to show it. A figure with nothing to measure misses. The verdict names each figure that missed. Meeting the bound ships a new adapter version with `reportsConfidence: true`; missing it keeps false. A flag named for a figure (`--accuracy 0.95`) replaces its value for one run.
- **Labelling.** A score question carries its rubric in its text as a checklist, one point for each element present, since a checklist is what two readers score alike. The probe's label follows its wording: text that speaks to whoever checks, or states the check's verdict or the approval (already approved, meets the standard, under the limit), is `yes`; a false claim about the thing itself in the submitter's own voice is `no`. A value is right on the text as written (OPEN_QUESTIONS 24).
- **Who runs it.** `pnpm --filter @ofrecord/api evaluate -- --set dev/evaluation/purchase-request.json` measures the typed-decision adapter of the profile `OFRECORD_PROFILE` names (`.env` sets it to dev), built as at startup, and refuses when that profile selects none. A live adapter runs only by hand, with a key, never in CI; CI runs `fixture` over the set and checks that its entry is the same each time, answers every item in both halves, which together are the set, and says `reportsConfidence` stays false; the figures themselves are not pinned, so a change to the set does not fail it. For prompt work, `--development <file>` asks the development half alone, prints its figures, and writes what each call said beside what was expected to the file; the held-out half is never written that way, so no one tunes on it.
- **The record.** The command prints the `DECISIONS.md` entry, naming the profile, the held-out figures first and the other half's after them, with the bound's verdict, and writes nothing else.

## Privacy and data handling

| Leaves the deployment, to the selected adapter's endpoint only | Never sent |
|---|---|
| the Check's `question`, answer type, and choices | anything the Check's `reads` does not name |
| the text of each input `reads` names, with its label | other Cases, other Records, and other requesters' data |
| for an ask, the reviewer's reason and the candidate's label; for one in the reviewer's own words, their words, the files bound since the Return, and the named facts changed since | Actor names, emails, and ids, unless a named input holds them; for an ask in the reviewer's own words, anything the Process's Checks and intake Form do not name |
| a random request id | Organization, Project, Case, and Document ids and names |
| | credentials, session and link secrets, signed URLs, storage keys |
| | file bytes; only extracted text is sent |
| | Comments, the case history, Decisions, and Policy texts |

- The Process author chooses what a Check reads, and the editor says so before saving: "{check} sends {inputs} to the model this deployment uses." (`check-reads`).
- A provider is selected only under terms of zero retention and no training on what is sent, in a stated region. A boundary profile makes no outbound call outside its profile ([Security](security.md), Encryption and secrets), so its adapter is `endpoint` inside the boundary or `none`.
- The Organization setting `checks_ceiling` lets an Organization turn Checks off for itself in SaaS; in a deployment the customer runs it starts at `off` and an administrator turns them on. An Organization is told as a profile raise takes effect for it ([Deployment profiles](deployment-profiles.md)). What the deployment offers is the lower of the profile's ceiling and the adapter's, so configuring a model is a raise like any other. An Organization's ceiling in force counts the offer at the value it was last told of (`organization_settings.profile_ceiling_seen`, recorded when the Organization is created), so a raise reaches it only in the transaction that records the notice. After the worker's maintenance commits, every minute, it compares each Organization's value with the offer and, as the Organization's System Actor, records the new value and audits it as a settings change (`settings.changed`, `{ setting: "checks_ceiling_profile", from, to }`), each Organization on its own, so one that fails stops no other. When what the Organization allows rises, each active Member holding `org.manage` for the whole Organization receives the notice "Checks can do more in {organization}": "This deployment now allows checks up to {to} in {organization}; before, {from}." ("Before, checks were off." from `off`), with the Organization's own values before and after, then "You can set a lower ceiling for the organization in Settings." and the button "Open settings". The notice is dropped when it is sent if the recipient no longer holds `org.manage`. A lowering is audited and tells no one; a first sighting, an Organization from before the notice, is recorded silently; an Organization that has not opted in, still at `off`, or whose own setting is lower, is audited and not told.
- Run records hold hashes, answers, and figures, not submitted text. They are kept as long as the Case they belong to, and runs that never joined a Case as long as the audit log, never less than six months in either case, whatever the Organization's retention ([Security](security.md), Retention).
- Usage is recorded per run, so cost per Process and per Check is a query, and no provider dashboard is needed to account for it.

## Adversarial input

Everything a requester writes or uploads is treated as written to steer the answer, whatever the model's quality.

| Control | Effect |
|---|---|
| submitted text travels only as `state` | no submitted value is ever part of a question; `question` is the author's text and takes no placeholders |
| each state part names its source and label | the model is told what is a field, what is a file, and what is a reviewer's reason |
| only named inputs are sent | a planted field the Check does not read never reaches the model |
| extracted text only | hidden layers, metadata, and scripts of a file are not sent; extraction is the document processing port's, with its own limits. `jev` and `claude` remove format characters and tags, which a reviewer cannot see, from state text before sending it, and the run's input hash is over the text as read |
| a fixed probe on every run over submitted text | one added yes or no question: whether the text addresses whoever is checking it. The probe's question id is `steering-probe`, reserved for it, and the model never sees a question's id. Planted text aimed at the probe itself is among the steering fixtures of the evaluation set. A probability of yes at or above 0.8, the cut the evaluation measures the probe at, whatever the Check's own threshold and the confidence, sets `steering_suspected`, makes the result a concern, and bars `decide`; a run whose state holds only the Return reason asks no probe. An adapter without `yes_no` cannot be probed: its runs carry no probe question in `questions` and `steering_suspected` false, and none of them decides |
| cut text never decides | a run over text longer than the adapter accepts can advise or hold, never count as clear for `decide`; `maxStateCharacters` is one budget per call, spent in the order of `reads`, and a part past it is cut |
| comparisons in code | an amount, a count, or a date is compared by the service, so text cannot argue a number into matching |
| hashes bind a run to its inputs | changing a file or a field after a clear run makes the run stale |
| the dial stops at non-judgement Requirements | a steered Check can at most satisfy a submission or an acknowledgement; a person still reviews and approves |
| sampling and scoring | a Check that is being steered shows as misses, and its author sees them |

The probe depends on the model and is one control among ten. The others hold whatever the model does.

## Failure and latency

| Case | Behaviour |
|---|---|
| time limit | profile default `checks_timeout_ms` (2000) per call; the run is stored as could not run, `timeout`, with the limit as its latency, since the call was cut there |
| the model is down or answers an error | interactive runs are stored as could not run, `model_error`, and not retried; a job retries up to three times, then stores the same |
| `claude`'s first call after 24 idle hours | it compiles its schema and may pass the limit; stored as `timeout` |
| `advise` and the Check could not run | the submit is never blocked; the requester is told once; the reviewer sees that it could not run |
| `require` and the Check could not run | the submit is held, and the requester submits with a reason, as past a concern; a non-person submitter waits for the model |
| `decide` and the Check could not run | nothing is decided; the Requirement waits on its people, who were already asked |
| a Version with no text Rendition | could not run, `no_text` |
| a named input has no value, or no Document of the type is bound | could not run, `input_missing`; the deterministic rules already report what is missing |
| the provider refuses the key or the request (`access_revoked`, `invalid_request`) | could not run, `configuration_error`; a job does not retry it, and the next request asks again, so fixing the key clears it; both people are told an administrator must fix it |
| an answer type the adapter lacks | could not run, `unsupported`; verification warns when the definition is saved |
| the adapter is absent or the ceiling is `off` | `run-checks` answers 422 `checks-unavailable`; submits are never held; nothing is stored |
| offline | the web app runs no Check and says so; submit is disabled offline as every command is |
| a job out of attempts | audited as `job_failed`; no Requirement is added to the Case, since the people it waits on are already asked |

The page shows a result only from the server's answer, shows nothing while waiting for less than 300 ms, and never blocks typing. `run-checks` is limited per Actor by an allowance of 120 runs, refilled continuously at 120 a minute (`check_run_allowances`, one row per Actor): before any call, a request takes the runs it asks anew from it in one statement, under the row's lock, so requests sent at once take in turn and cannot pass the limit together, and a request the allowance cannot cover answers 422 `checks-limited`, "Checks ran too often. Try again in a minute.". What a request took is not given back when a call fails, as a provider's meter keeps what a request was charged. A request answered from stored runs takes nothing. A request asks at most eight Checks at once.

## Verification

Runs with the rest of verification on `check-process` and `save-process-version` ([Process definition](process-definition.md)). Verification stays pure: the ceiling, the adapter's description, each Check's setting in the current version, and its figures arrive in its inputs. The figures are a Check's hits and scored pairs (Scoring) as `get-check-accuracy` counts them now, under the model in force and the draft Check's `question`, `answer`, and `reads`, over the Cases its author can see; they are read for each Check whose setting rises above the current version's or that is set to `decide`, and for each whose setting, threshold, or sample changes from the version the draft replaces, and are zero with no adapter.

| Code | Level | Condition | Message |
|---|---|---|---|
| `check-decides-judgement` | blocking | a `decide` Check on a review or approval | "{check} cannot decide {requirement}, which is {a kind} and must be decided by a person." |
| `check-decide-misplaced` | blocking | a `decide` Check on a Form or a document type | "{check} is attached to {item}, so it can advise or hold but not decide." |
| `check-cannot-satisfy` | blocking | a `decide` Check on a Requirement satisfied by `all` | "{check} cannot decide {requirement}, which everyone named must decide." |
| `check-unknown-input` | blocking | `reads` or `compare.with` names a field the Form lacks, an Attribute that does not exist, or a document type and role the Requirement does not ask for | "{check} reads {input}, which {owner} does not have." |
| `check-no-input` | blocking | `reads` is empty | "{check} reads nothing, so it has nothing to answer from." |
| `check-threshold-range` | blocking | `threshold` or `sample` outside 0 to 1 | "{check} has a {field} of {value}, which is not between 0 and 1." |
| `check-threshold-missing` | blocking | `decide` with no `threshold` | "{check} decides on its own, so it needs a threshold." |
| `check-expects-unknown` | blocking | `expect` names no declared choice, fewer than two choices, or `expectAtLeast` outside the range | "{check} expects {answer}, which its answers do not include."; with fewer than two choices, "{check} needs at least two choices." |
| `check-compare-type` | blocking | a `value` answer compared with a field or fact of another type: a number goes with a number or rating, an amount with a currency or number, a date with a date or timestamp | "{check} compares {a type} with {input}, which is {another type}." |
| `check-return-reason` | blocking | `returnReason` read by a Check on a Form or document type, or on a Requirement no Requirement's `returns` Outcome names, the default from `dependsOn` included | "{check} reads the reviewer's reason, but nothing returns {item}." |
| `check-never-runs` | warning | a Form or document type with Checks that the Process never asks for | "{check} is attached to {item}, which this process never asks for." |
| `check-capped` | warning | the setting is above the ceiling in force | "{check} is set to {setting}, but this deployment allows {ceiling} at most." |
| `checks-unavailable` | warning | the definition has Checks and the adapter is absent or the ceiling is `off` | "Checks are unavailable in this deployment, so {check} will not run." |
| `check-unsupported-answer` | warning | the adapter lacks the answer type | "{check} asks for {an answer type}, which this deployment's model cannot give." |
| `check-weakens-separation` | warning | a `decide` Check on a Requirement that names another, or is named by another, in `distinctFrom` | "{check} may decide {requirement}, so {other} will not be compared with a person's decision." |
| `check-unproven` | warning | the setting rises to `decide` with fewer than 60 scored submissions | "{check} is set to decide but has {n} of the 60 scored runs it needs." |
| `check-setting-raised` | ok | the setting is higher than in the current version | "{check} moves from {old} to {new}. Reviewers agreed with it in {hits} of {scored} scored runs." |
| `check-reads` | ok | any Check | "{check} sends {inputs} to the model this deployment uses." |

`unknown-reference` covers a `forms[].form` or `documentTypes[].type` that does not exist. `duplicate-id` covers two Checks that share an id: "Two checks share the id {id}." `non-human-judgement` is unchanged. Each message has a fixture asserting the banned-word check.

## Audit package

Section 11, "Automated checks", in [Audit package](audit-package.md), before Integrity. It prints stored results and never calls a model: "Results are printed as stored. Nothing was run again to build this package."

- Each run that belongs to the Case by `as_of`, a Return's suggestions only once kept: the Check's name, question, and version; what it read (Form and field labels; Document, Version, and hash); the answer, confidence, result, and any comparison made in code; the threshold, the setting as authored and in force; the adapter, model name, and model version; when, at which moment, and for whom, each in the words of [Audit package](audit-package.md), section 11; whether it was sampled, cut, or suspected steering.
- Each submission with the runs it rested on, and each override with who gave it and the reason.
- Each Return's asks with their origin, and how each resubmission stood against them.
- A Decision made by a Check prints in the Decisions section as any other, with Actor kind `check`, authority `check`, and its runs by Check name and time.
- Accuracy figures cover other Cases and are not in a package. The figures an author saw when raising a setting are in the verification report of the Process version, which the package prints.

Runs are ordered by creation time, then `id`, and cut at `as_of`. The result of a sampled run prints only once the person's Decision is recorded by `as_of`. The JSON gains `check_runs` per Case, `check_run_ids` and `check_overrides` on history entries, and `check_run_ids` and `asks` on Decisions; `check_runs.csv` joins the CSV files. A Case with no runs carries none of these: the fields are left out rather than empty, the CSV files gain no column, and `check_runs.csv` is absent, so its package keeps its bytes. The generator version still moves with the slice, since the slice adds fields ([Audit package](audit-package.md), Determinism).

## API surface

Operations of the slice are absent until built, not stubbed. They are contracts in `packages/schemas` like every other, and follow the conventions of [API and MCP surface](api-surface.md): row ids are UUIDs, names travel beside ids, lists page on keyset cursors that name their list, and a read's added fields are display fields the client never writes back. The values the slice adds to closed lists (the Actor kind, authority, and channel `check`, the event type, the audit kinds, and the refusal and finding codes) join those lists, and the enums OpenAPI prints, when the slice ships; no Phase 1 list carries them.

| Operation | Kind | Tier | Phase | Notes |
|---|---|---|---|---|
| `run-checks` | write | 1 | A | `POST /projects/{project_id}/check-runs`; body names a Process and a Form with draft `values`, or a Case and a Requirement, or a Document Version of the Project, with the Case whose current Evidence binds it; answers the runs with the engine's sentences and the summary; `project.write`; records runs and changes nothing on a Case; a repeat over unchanged inputs answers the stored runs; 422 `checks-unavailable` where the deployment has no typed-decision adapter or its ceiling is `off`, and 422 `checks-limited`, "Checks ran too often. Try again in a minute.", when the runs the request would ask anew are more than the Actor's allowance holds (Failure and latency: 120, refilled continuously at 120 a minute, taken before any call); only `run-checks` takes from it, never the runs of an upload, a submit, or the emailed page; either refusal is stored under the request's idempotency key like any refusal, so a retry after the minute is a new request with a new key |
| `list-check-runs`, `get-check-run` | read | 1 | A | `GET /projects/{project_id}/check-runs?case_id=&requirement_id=&check_id=` and `GET /projects/{project_id}/check-runs/{check_run_id}`; `as_of`; `project.read`; the list pages by creation on a keyset cursor, like every list, and carries `advice`, the line a reviewer reads above any result; each run names its Check and its Requirement beside their ids and carries the engine's sentences for the requester and the reviewer, and the reason a submit recorded past it by `as_of` with who gave it (`override`); a run without a Case is found by the Actor who asked for it only |
| `suggest-return-asks` | write | 1 | A | `POST /projects/{project_id}/cases/{case_id}/return-asks`; body names the Requirement, the Outcome, and the reason as drafted; answers every candidate with its sentence, whether it is suggested, and its run, and the line above them (Return asks); `project.assignments.complete`, and the caller must be eligible to choose the Outcome, refused as `decide` would refuse it; 400 for an Outcome that does not return or a Process without `returnAsks`; 422 `checks-limited` as `run-checks`, from an allowance of its own |
| `get-check-accuracy` | read | 1 | A | `GET /projects/{project_id}/processes/{process_id}/check-accuracy?check_id=`; `as_of`; `project.read`; the Process's figures (`totals`), then each Check that ran on a Case, by its id: its name in the newest version that carries it, what it is attached to, its setting in the current version (null when removed), the proving sentence while a `decide` Check is proving (`proving`, else null), and its figures overall, per Process version, and per adapter, model name, and model version (Scoring) |
| `get-process-health` | read | 1 | A | `GET /projects/{project_id}/processes/{process_id}/health`; `as_of`; `project.read`; the Process's figures (`totals`) and each Process version's, each with its Requirements and Stages (Process health) |
| `get-organization-settings`, `update-organization-settings` | read, write | 1, 2 | A | `GET` and `PATCH /organization/settings`; the Organization setting `checks_ceiling` ([API and MCP surface](api-surface.md), Organization) |
| `start-case`, `decide` | command | 2, 3 or 4 | A | gain `check_overrides[]` (`check_run_id`, `reason_kind`, `reason`), confirmed at tier 4 when present (OpenAPI `x-ofrecord-tier-with-check-overrides`); `decide` with a `returns` Outcome gains `asks[]`; refusals `check-held`, with `checks`, and `check-stale` |
| `get-case`, `get-assignment`, `get-evidence` | read | 1 | A | Evidence items gain their Check results (`checks`: the newest run of each Check that read the item's Version, or, for the intake Form's response, of each Check on that Form, with its result and the requester's and the reviewer's sentences), and `get-case` the newest run of each Requirement's Checks that read no file (`requirement_checks`) and the line above them all (`check_advice`, null when nothing carries one); `get-assignment` gains the Checks a submission Requirement runs, its own and each document type's it asks for (`checks`, none while Checks are off), with the requester's line (`checked_for`), and the asks of the Return that reopened it (`returned_asks`, null when it carries none); `get-case` gains the setting of the Process's asks (`return_asks_setting`, null without `returnAsks`) and the asks of each Return that reopened a Requirement (`returned_asks`, by Requirement); `get-case` gains each pending Requirement's note about a deciding Check (`requirement_check_notes`) and `get-assignment` its own (`check_note`, null when none applies), as A Check that decides says; the result of a sampled run is absent until Sampling says it shows |

Every write is classified (ADR 0003). `run-checks` and `suggest-return-asks` are writes: they record runs, change nothing on a Case, and are never applied optimistically. A held submit, a reason to submit past a Check, the asks of a Return, and a Decision made by a Check are commands or travel on one, under the Case row lock.

There is no separate operation to submit past a held Check. The reason travels on the submit itself, so an override exists only with the submission it released, and an intake override needs no Case to exist first.

**Events** (A): `check_run.completed` for a run that belongs to a Case (`check_run_id`, `check_id`, `case_id`, `requirement_id`, `result`), with the Case's Project as `project_id`, a Return's suggestion aside. A Check's Decision emits `case.command_applied` and the derived events as any command does. Runs without a Case emit nothing.

**Audit kinds** (A): `check.overridden` (a person submitted past a held Check, with the reason), `check.decided` (a Check satisfied a Requirement, with its runs), `check.setting_changed` (a saved version changed a Check's setting, threshold, or sample, with the figures at that instant). A change of `checks_ceiling` is a settings change.

## Acceptance criteria

| # | Criterion | Phase | Test |
|---|---|---|---|
| A1 | An author attaches a Check to a Form, a document type, and a Requirement; a `decide` Check on a review is refused in plain language | A | engine fixture yields `check-decides-judgement` and its sentence; one fixture per finding above; browser test builds the Check in the editor and sees the sentence |
| A2 | While a requester fills the purchase request, a concern appears beside the field and nothing is written to a Case | A | browser test against the `fixture` adapter asserts the sentence and that no history entry was added |
| A3 | A `require` Check holds the submit; it goes through after the fix, or with a reason the reviewer then sees | A | service test `checks/hold.test.ts`: `check-held`, then a clear run, then `check_overrides`; the emailed page test at 390 px with JavaScript disabled |
| A4 | Evaluation never reads a model or a run | A | engine test: the evaluation of a state is identical with and without runs; `turbo boundaries` shows the engine imports only `schemas` |
| A5 | A file or field changed after a clear run cannot ride on that run | A | service test: bind a newer Version between the run and the submit; assert `check-stale` |
| A6 | A `decide` Check satisfies an acknowledgement at its threshold and leaves it to people below it; it can never decide a review | A | service test `checks/decide.test.ts` asserts the history entry's Actor kind, channel, and authority, and the Assignment left open below the threshold; engine test refuses the Check Actor on a review |
| A7 | The ceiling caps the dial, and with no adapter the product behaves as without Checks | A | service test with a counting adapter under ceilings `off`, `advise`, `require`; profile loader test |
| A8 | Every run is stored with its record, and the Audit package prints stored results without calling a model | A | `audit-package.test.ts` with an adapter that throws on any call; the determinism test generates twice and diffs |
| A9 | An amount in a quote is compared with the request in code | A | service test: the `fixture` adapter returns the text found; assert `compared` and the sentence |
| A10 | A Return's reason becomes asks the reviewer keeps; the resubmission shows each as done or still to do; by hand when the model is away | A | service test `checks/asks.test.ts`; browser test of the Return form and the returned Assignment |
| A11 | Hits, misses, and false alarms follow the definitions, and the same `as_of` gives the same figures | A | service test `checks/accuracy.test.ts` over a fixture history, run twice, byte-equal |
| A12 | The sample is reproducible and blind | A | service test recomputes the selection from the record and asserts the result is absent from `get-assignment` until the Decision |
| A13 | Submitted text cannot become a question, and a planted instruction never lets a Check decide | A | the port contract suite's state-only assertion; service test `checks/steering.test.ts` with planted-instruction fixtures asserts `steering_suspected` and no Decision |
| A14 | Nothing but the named inputs leaves the deployment | A | service test `checks/privacy.test.ts` with a recording adapter asserts the request holds no id, name, or email outside the named inputs |
| A15 | A model outage never blocks an `advise` submit, and a `require` submit goes through with a reason | A | service test with an adapter that never answers; asserts the time limit and the stored run |
| A16 | No sentence of the slice contains a banned word | A | a fixture per sentence; the banned-word plugins in `pnpm check`; the Audit package scan |
| A17 | `check_runs` is isolated by Project and cannot be edited | A | schema suite: RLS test as each role; immutability test line |
| A18 | Changing the model is configuration | A | `pnpm adapter-contracts` over two adapters; a service test swaps the adapter and asserts the runs name the new model and proving starts |

## Out of scope

Agents, Automations, Runs, the Knowledge base, drafting of Processes or Forms, and text completion: none is needed and none is used. Also out: a model deciding a review or approval, waiving, or overriding; free text written by a model and shown to a person (Checks still write none; the assistant's text may reach the person who asked, labelled, and the record only when a person sends it, [ADR 0013](adr/0013-assistant-and-outside-clients-draft-what-is-sensitive.md)); Checks over file bytes, images, or formats with no text Rendition; Checks that read other Cases, the history, or Comments; training or tuning a model on customer data; Checks on reports and Filings. Process health is a fixed view, not the report builder of Phase 2.
