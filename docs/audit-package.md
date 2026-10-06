# Audit package

The bundle an auditor receives for one Case or a set of Cases. It joins the case history (what happened) with Attribute value history (what was true).

## Inputs

| Input | |
|---|---|
| `case_ids[]` | one Case, named by the path of `generate-audit-package`; a `list-cases` filter is 2 |
| `as_of` | default now; never later than now ("Choose a time no later than now.") and never before the Case started ("Choose a time after the case started on {instant}."). Everything after it is excluded. Policy versions shown are those in force at each Decision's instant |
| `include_file_content` | 2; Phase 1 packages reference files by hash and name |
| `formats[]` | `pdf`, `json`, `csv`; default all. `json` is always included, since the others are rendered from it, and the formats are kept in the order `json`, `pdf`, `csv` |

`generate-audit-package` records the request as an `audit_packages` row, `queued`, with the requester as `created_by_actor_id` (answered as `generated_by_actor_id`), and answers 202. Generation is a job in the worker, up to three attempts. It first checks that the requester still holds `project.audit_package.generate` in the Project; if not, the package fails at once with "The person who asked for this package may no longer generate one." Otherwise it reads the bundle under a share lock on the Case and its Record and commits, so no lock is held while the files are written and the PDF renders. A second transaction locks the row again, checks it is still `queued`, stores the ZIP in object storage as a File (`application/zip`, named `case-{number}-audit-{yyyy-mm-dd}-{hhmmss}.zip`, from `as_of` in UTC to the second; the stored bytes are removed if that transaction rolls back), and marks the row `ready` with its hashes, once. A package generated again with the same bytes reuses the same File. The package is retained with the Case and logged as `audit_package.generated` in the audit log and as an event. A package that runs out of attempts is `failed` with "The package could not be generated. An administrator can read the error in the audit log."; the error is in the `job_failed` audit event, and the requester gets a notice that names the case and ends with the same second sentence. Either failure is announced as the event `audit_package.failed`, with the Case and the reason, from the one place that marks a package failed, so a client showing a queued package learns of either outcome. Nothing is added to the Case. `get-audit-package` answers the row, and once it is ready the File and a download link valid five minutes; the File is visible to the requester and to every Member who reads the Case.

## ZIP

```
manifest.json      inputs, as_of, generated_at, generated_by, generator version, package hash, hash of every other file
package.json
package.pdf
csv/               actors, assignments, attribute_history, cases, comments, comment_versions (only when a comment was edited), decisions, evidence, history, policy_versions, requirements, shares;
                   check_runs when the Case has Check runs (A)
files/             only with include_file_content: <sha256>-<original_name>
```

Entries are written in that order: `manifest.json`, `package.json`, `package.pdf` when asked, then the CSV files sorted by name. Every entry carries `generated_at` as its time, so the same files at the same instant give the same ZIP bytes.

Generation metadata lives in `manifest.json` and in the cover's generated line of the PDF, nowhere else. The hashes:

- **Package hash**: SHA-256 of `package.json`. It is `manifest.json`'s `package_hash`, on the cover, in every page footer, in the integrity section, on the `audit_packages` row and in `get-audit-package` as `package_hash`, and in the `audit_package.generated` audit event and event as `package_hash`. Regenerating the same inputs keeps it.
- **Manifest hash**: SHA-256 of `manifest.json`, on the row as `manifest_hash`.
- **ZIP hash**: SHA-256 of the ZIP, on its File as `sha256` and in the audit event and event as `file_sha256`. It changes with `generated_at`.

`manifest.json` lists every other file with its SHA-256 and size; the PDF's own hash is there and nowhere in the PDF.

## PDF sections

Multi-Case packages (2) repeat 2 through 9 per Case after a combined cover and index. Headers carry the Case number and `as_of`, printed to the second ("3 May 2026, 14:05:07 UTC", the engine's `formatInstant`), as the cover and the timeline print instants; other times are to the minute (`formatDateTime`); footers "Package hash" and the hash, and "Page n of m". A section with nothing to show says so by the instant itself: "No decisions by 3 May 2026, 14:05:07 UTC.", and a Case not ended reads "Not ended by" the instant. Pages are Letter. The PDF is rendered from an HTML document that is self-contained: no script, nothing fetched, a content security policy that forbids both, the design system's colour tokens declared in its own style and held equal to `packages/ui/src/styles/theme.css` by test, and fonts a print host has.

1. **Cover.** Headed by the Case number and the Record display name, and not numbered. Organization, Project, Case number, Record display name, Process and version, final state or the engine's standing sentence ("Active stage: Review. Open: Budget review."), `as_of`, generated at and by, package hash. "This package reflects the record as of {as_of}." The Record display name is the value at `as_of` of the first `text` Attribute of the Record's Object, not archived, in creation order, that has one; otherwise "Case {number}".
2. **Summary.** Started when and by whom, ended when and how, counts of Decisions, Evidence, and the Actors section 7 lists, whether any Requirement was added, removed, waived, or overridden.
3. **Timeline.** One row per history entry in order: its sequence, the time, its sentence as `get-case-history` gives it as of an instant ("Ana Ruiz chose Approve on Legal clearance."; "Sam Lee added Security clearance by email: ..."), and where the Case stood after it: the Requirements still to be worked, the Milestones reached, and any Milestones lost. Names come from the version in force at the entry.
4. **Decisions.** One block each: Requirement name as named in the version in force, Outcome and effect, Actor and kind, authority exercised and on whose behalf, channel, time, deadline and whether met, reason, Evidence cited (Document, Version, hash), Policy versions cited (citation, version, effective dates), Conditions created (none in Phase 1), and whether a later command by `as_of` superseded it.
5. **Evidence.** Every item once: Requirement (empty for an item toward no Requirement) and role, kind, what it superseded, added by, channel, when. Documents show name, type, Version number, content type, size, SHA-256, and whether bytes are included; Form responses render their values as a table with the Form version. Facts (the Attribute, value, and interval) and references (the URL or identifier) are Evidence kinds of Phase 2.
6. **Attribute history.** One table per Attribute that ever held a value on the Record or Case: `active_from`, `active_until`, value, set by, channel, history entry.
7. **Actors.** Every Actor named above: the display name snapshots from their Decisions, current display name, kind, Organization, Roles held at `as_of` (headed "Roles then"). External Participants show their Party (2).
8. **Policy versions.** Full text of every version cited, once each, headed as section 4 names it (its citation, else its Policy's name, then its version), with citation, effective dates, source.
9. **Requirements.** Each Requirement the Case had at `as_of`: origin (definition, added, or Condition), enforcement, status at `as_of` (headed "Status then"), what satisfied or waived it, and the reason for any addition, removal, waiver, or override. Then each Process version the Case ran under: its Requirement table and verification report findings; if the Case migrated, each migration with the versions it moved between and the difference applied.
10. **Shares and Comments.** Shares active before `as_of` with scope and lifecycle (none in Phase 1). Comments in thread order (by creation time, then id), each body's markdown rendered as the web app renders it, a mention as "@" and the name, and a link as its text followed by its address in parentheses; a Comment deleted by `as_of` shows "[deleted at {time}]" when its author deleted it, or "[deleted by {name} at {time}]" when someone who manages the Project did. A Comment edited by `as_of` prints its body then, "Edited at {time}.", and each earlier body, oldest first, in a quote's left rule, each after the first under "Earlier, at {time}:".
11. **Integrity.** Package hash, with what it is the SHA-256 of, every file rendered before the PDF with its hash and size, and confirmation that history sequence numbers for each Case are contiguous from 1, or the missing numbers when they are not.
12. **Automated checks** (A). Printed before Integrity, and per Case in a multi-Case package; present only when the Case has Check runs by `as_of`. It opens with "Results are printed as stored. Nothing was run again to build this package." Then each run that belongs to the Case: the Check's name, question, and version; what it read (Form and field labels; Document, Version, and hash); the answer, confidence, and result, and any comparison made in code; the threshold and the setting as authored and in force; the adapter, model name, and model version; when, at which moment, and for whom; whether it was sampled, read text that was cut, or suspected steering. Then each submit with the runs it rested on and each reason given to submit past a held Check, and each Return's asks with how each resubmission stood against them. A Decision made by a Check prints in section 4 as any other, with Actor kind `check`, authority `check`, and its runs by Check name and time. The result of a sampled run prints only once the person's Decision is recorded by `as_of`. Accuracy figures cover other Cases and are never in a package; the figures an author saw when raising a setting are in that Process version's verification report, in section 9.

## Known limits

- Every section starts a new page, however short.
- The attribute history's Entry column is empty for values set when the case started.
- The ZIP has no top-level folder, so it unpacks its files where it is opened.
- A package that fails because the requester lost the permission writes no audit entry and sends no notice; the reason is on its row and in its event.

## JSON

```json
{
  "schema_version": 1,
  "as_of": "...",
  "organization": { "id", "name" }, "project": { "id", "name" }, "filter": { "case_ids": [] },
  "cases": [ { "id", "number", "display_name", "record": { "id", "object": { "id", "name" }, "display_name" },
               "process": { "id", "name" }, "process_version_id", "started_at", "started_by_actor_id",
               "ended_at", "final_state", "requirements_as_of", "milestones_as_of", "stages_as_of", "history",
               "decisions", "evidence", "form_responses", "attributes", "attribute_history", "assignments",
               "comments", "shares", "migrations", "integrity" } ],
  "actors": [], "policy_versions": [], "process_versions": []
}
```

Record shapes are the public API shapes for `get-case-history`, `get-evidence`, `get-record-history`, and the other row reads, with fields added beside them, so an API consumer reads the bundle with no second parser; a test proves each public row schema parses its bundle items. Decisions add `sequence`, `superseded_by_sequence`, and `deadline_met`; Evidence adds `sequence`, `requirement_name`, and its `document` (Document, type, Version, and File, `bytes_included: false`); Attribute values add `case_id`, `attribute_name`, `value_text`, and `history_sequence`, a date's `value_text` as "3 May 2026" and a time's as "3 May 2026, 14:05 UTC"; Form responses add each field's `value_text`, and a list-valued answer prints its labels joined by commas; a Comment deleted by `as_of` has a null `body` and names who deleted it in `deleted_by_actor_id`, and a body is the markdown as stored; a Comment edited by `as_of` adds `edited_at`, when its body then was written, and `versions`, its earlier bodies with their times, oldest first, and both are absent from a Comment never edited, so a package with no edits keeps its bytes; Requirements at `as_of` are the evaluation without what today's grants decide (`eligible`, `barred`, `waitingOn`) and with their `case_requirement_id`. History entries carry `requirement_name`, `open_requirements_after`, and `milestone_names_after` as names. Every id in the bundle resolves to a display name in the same bundle, and a test checks it. The assisted submission slice (A) adds `check_runs` to each Case, in the shape `get-check-run` answers, with `check_name` and `sequence` of the entry that rested on it; history entries add `check_run_ids` and `check_overrides`, and Decisions add `check_run_ids` and `asks`. The fields are absent from a package whose Case has no runs, so such a package keeps its bytes.

## CSV

One file per array, flattened, with a header row: RFC 4180 with CRLF line ends and a UTF-8 byte order mark; nested arrays become semicolon-separated values; ISO 8601 UTC dates; null is an empty cell; text a spreadsheet would run as a formula starts with an apostrophe. `history.csv` and `decisions.csv` carry `case_number` and `sequence`, and `history.csv` carries the timeline sentence. Every id column that names something outside its own row has a name column beside it: each Actor id its `*_name` (`actor_name`, `on_behalf_of_name`, `created_by_name`, `assignee_name`, `author_name`, `deleted_by_name`, `waived_by_name`, `changed_by_name`, `started_by_name`), a Requirement id its `requirement_name`, a Process version id its `process_version_name`, and `satisfied_by_decision_ids` its `satisfied_by` ("Approve by Rowan Reviewer"); an id that names a row of another file of the package (a history entry, Decision, Evidence item, value, Policy version, or Comment) is that row's `id` there. A `requirement_name` is the name at `as_of`, else the name its first entry or Decision gave, else the Process version's catalog's, so an Assignment on a Requirement removed before `as_of` is still named. A test checks both over the acceptance package. A number Attribute's value is written as its numeral (12500), since a spreadsheet in a locale with a decimal comma reads "12,500" as 12.5; `value_text` groups it for people, and a currency cell keeps its unit, which no spreadsheet reads as a number. `comment_versions.csv` (`case_number`, `comment_id`, `created_at`, `body`) is written only when some Comment was edited by `as_of`, one row per body of each edited Comment, oldest first, its body then last. `check_runs.csv` (A) is written when the Case has runs, one row per run, with `check_name`, `requirement_name`, and `asked_by_name` beside the ids.

## Determinism

- History, Decisions, and Evidence are ordered by `sequence`, then `id`; Attribute values by `active_from`, then history sequence, then `id`; Comments by `created_at`, then `id`; Actors by display name, then `id`; Policy versions by Policy name, version, then `id`; Process versions by version; Requirements in evaluation order. Strings compare by UTF-16 code unit, never by locale.
- `as_of` cuts the history at the last entry recorded by then and reads it as that prefix, by `sequence`: the state, the entries, Decisions, and Evidence always agree. An entry's `occurred_at` never falls below the one before it (a command that finds the clock behind the latest entry records that entry's instant), so the prefix is also everything recorded by `as_of`.
- A Document's current Version as of an instant is its highest `version_number` made ready (`ready_at`) by then, so a Version processed later marks no earlier Evidence stale in a package for an earlier instant.
- The Attributes in a package are those created by the last entry by `as_of` (judged by the database's clock, which `attributes.created_at` and the entry's `created_at` share) and any that held a value by then; one added later is left out.
- `as_of` filters both stores, and Comments and Shares by timestamp. A value closed after `as_of` reads as still active, a Decision superseded after it as not superseded, a Comment deleted after it as not deleted, an Assignment closed after it as open, and a Case ended after it as not ended; the definition is the one in force at the last entry by `as_of`, so a Case read as of before a migration shows its first version only.
- Requirement and Outcome names come from the snapshots on `decisions` and from the version in force at each entry, never from the current version. Where no snapshot exists, a package uses current names: Actors (beside the names their Decisions recorded), Attributes, Documents, document types, the Organization, Project, Process, Object, Forms, and Policies. Renaming one of them changes a regenerated package's `package.json` for the same `as_of`.
- `package.json` is canonical JSON (RFC 8785 member order and number form), indented by two spaces, with a trailing newline; the manifest is written the same way. Regenerating with the same inputs produces an identical `package.json` and identical CSV files; at the same instant, identical HTML and ZIP bytes too. At a later instant only `generated_at`, the manifest, the PDF's cover line, and the hashes that cover them change.
- The PDF is rendered from the JSON. A test renders the same bundle twice and diffs the text layer.
- The generator version in the manifest (`ofrecord-audit-package/6`) moves whenever the same Case and `as_of` would give different bytes. A change that adds a field moves it at once, so the assisted submission slice (A) moves it; a change of text or layout moves it only once a package under the current version has been deployed, so until then the changes of one release share it.
- Check runs (A) are ordered by creation time, then `id`, and cut at `as_of` like everything else. The generator reads stored runs and never calls a model, so a package for the same `as_of` is the same bytes whatever model the deployment uses now; a test generates with an adapter that throws on any call.

## Never in a package

Data outside the requester's access (a Share recipient's package covers only their scope, and the cover says so); anything after `as_of`; an id without a name beside it. The acceptance test scans the HTML and the PDF text for any UUID and finds none (the integrity section prints paths and hashes, not ids), and scans every CSV cell outside an id column the same way. No banned word reaches a package: its text is built from the literals `pnpm banned-words` scans and from what people entered, and Chromium lays out text without adding any.
