# Audit package

The bundle an auditor receives for one Case or a set of Cases. It joins the case history (what happened) with Attribute value history (what was true).

## Inputs

| Input | |
|---|---|
| `case_ids[]` or a `list-cases` filter | one Case or many |
| `as_of` | default now; everything after it is excluded. Policy versions shown are those in force at each Decision's instant |
| `include_file_content` | default false; otherwise files are referenced by hash and name |
| `formats[]` | `pdf`, `json`, `csv`; default all |

Generation is a job in a worker. The result is one ZIP in object storage, referenced by hash, retained with the Case, and logged as `audit_package.generated`.

## ZIP

```
manifest.json      inputs, as_of, generated_at, generated_by, generator version, hash of every other file
package.pdf
package.json
csv/               cases, decisions, history, evidence, attribute_history, actors, policy_versions, comments, shares
files/             only with include_file_content: <sha256>-<original_name>
```

Generation metadata lives only in `manifest.json`. Regenerating with the same inputs produces an identical `package.json` unless an Actor has been renamed, since the Actors appendix uses current display names.

## PDF sections

Multi-Case packages repeat 2 through 9 per Case after a combined cover and index. Headers carry the Case number and `as_of`; footers the package hash and page.

1. **Cover.** Organization, Project, Case number, Record display name, Process and version, final state or active Stage and open Requirements, `as_of`, generated at and by, hash of `package.json`. "This package reflects the record as of {as_of}."
2. **Summary.** Started when and by whom, ended when and how, counts of Decisions, Evidence, and distinct Actors, whether any Requirement was added, removed, waived, or overridden.
3. **Timeline.** One line per history entry in order: time, plain-language description ("Legal clearance: Approve, by Ana Ruiz via web"; "Security clearance added by Sam Lee, reason: ..."), open Requirements and Milestones after, including Milestones lost.
4. **Decisions.** One block each: Requirement name as named in the version in force, Outcome and effect, Actor and kind, authority exercised and on whose behalf, channel, time, deadline and whether met, rationale, Evidence cited (Document, Version, hash), Policy versions cited (name, citation, version, effective dates), Conditions created, and whether a later command superseded it.
5. **Evidence.** Every item once: Requirement and role, kind, what it superseded, attached by, channel, when. Documents show name, type, Version number, content type, size, SHA-256, and whether bytes are included; Form responses render their values as a table with the Form version; facts show the Attribute, value, and interval; references show the URL or identifier.
6. **Attribute history.** One table per Attribute that ever held a value on the Record or Case: `active_from`, `active_until`, value, set by, channel, history entry.
7. **Actors.** Every Actor named above: display name, kind, Organization, Roles held at `as_of`. External Participants show their Party.
8. **Policy versions.** Full text of every version cited, once each, with citation, version, effective dates, source.
9. **Requirements.** Each Requirement the Case ever had: origin (definition, added, or Condition), enforcement, status at `as_of`, what satisfied or waived it, and the reason for any addition, removal, waiver, or override. Then the Process version's Requirement table and verification report; if the Case migrated, both versions and the difference applied.
10. **Shares and Comments.** Shares active before `as_of` with scope and lifecycle. Comments in thread order; deleted Comments show "[deleted by author at {time}]".
11. **Integrity.** Package hash, every file with its hash, and confirmation that history sequence numbers for each Case are contiguous from 1.

## JSON

```json
{
  "schema_version": 1,
  "as_of": "...",
  "organization": { "id", "name" }, "project": { "id", "name" }, "filter": {},
  "cases": [ { "id", "number", "record", "process", "process_version_id", "started_at", "started_by_actor_id",
               "ended_at", "final_state", "requirements_as_of", "milestones_as_of", "history", "decisions", "evidence",
               "attribute_history", "assignments", "comments", "shares" } ],
  "actors": [], "policy_versions": [], "process_versions": []
}
```

Record shapes are the public API shapes for `get-case-history`, `get-evidence`, and `get-record-history`, so an API consumer reads the bundle with no second parser. History entries carry `requirement_name`, `open_requirements_after`, and `milestones_after` as names. Every id in the bundle resolves to a display name in the same bundle.

## CSV

One file per array, flattened; nested arrays become semicolon-separated ids; ISO 8601 UTC dates; header row. `history.csv` and `decisions.csv` carry `case_number` and `sequence`.

## Determinism

- Order is `occurred_at`, then `sequence`, then `id` for stability.
- `as_of` filters both stores, and Comments and Shares by timestamp.
- Requirement, Outcome, and Attribute names come from the snapshots on `decisions` and from the version in force at each entry, never from the current version.
- The PDF is rendered from the JSON. A test renders the same bundle twice and diffs the text layer.

## Never in a package

Data outside the requester's access (a Share recipient's package covers only their scope, and the cover says so); anything after `as_of`; an id without a name beside it. The banned-word check runs over the PDF text layer and the JSON in CI.
