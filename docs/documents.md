# Documents

A Document is a work product with a continuing identity across edits and formats; a File is one set of bytes. A Document Version bound to a Case is one kind of Evidence, beside Form responses, facts, and external references. Reviews and Decisions are made against exact Versions, never against "the latest file". Editing of files happens outside the product; only Versions cross into it.

## Objects

| Object | Meaning |
|---|---|
| **Document** | Stable identity: a memorandum, a budget, a signed agreement. Belongs to a Project or, for Organization-level content, the Organization. Has a document type. |
| **Version** | An immutable snapshot of a Document's content: one File, with who created it, through which channel, and what it supersedes. Numbered per Document. |
| **Rendition** | A derived representation of one Version, recording the Version and the producer. Never authoritative. Phase 1: extracted text. Later: PDF conversion, thumbnails, accessible formats, embeddings, summaries. |
| **Document type** | An Organization-level catalogue entry: slug, name, accepted content types. Requirements name types. |

## Intake

A Version moves forward through `received` (bytes stored, hash computed), `processed` (content type confirmed against the document type, Renditions requested), and `ready`, or to `failed` with a reason. `failed` is terminal; correction is a new Version. The Document's current Version moves only at `ready`. Only a `ready` Version may be bound to a Case. Abandoned uploads are cleaned up by a job.

## Versions on Cases

- `add-evidence` is the only path from a Document onto a Case. It binds one ready Version toward the Case, optionally toward a Requirement in a named role, and is recorded in Case history.
- A Version bound toward a Requirement is **superseded** when a newer Version of the same Document is bound toward the same Requirement and role; Decisions citing the superseded item are subject to the impact policy. A bound Version is **stale** when the Document has a newer current Version that has not been bound; the evaluation reports it and Decisions are untouched.
- Versions are never edited or removed. A Document may be archived, which hides it from new bindings and nothing else.
- A Rendition inherits its Version's visibility. Search over Renditions excludes superseded Versions by query.

## Requirements over documents

A submission Requirement may require documents by type and role; the schema is in [Process definition](process-definition.md). An entry matches Evidence toward the Requirement of that type whose role equals the entry's, or any role when the entry has none. The evaluation names each missing, stale, or superseded item by role, else by type: "The justification is missing." "The budget attachment changed after Financial review."

## Access

A Document is visible through the Project or Organization it belongs to and through the Cases it is bound to, within each Case's Share scope. Binding a Document to a second Case does not widen who can see the first. Preview, download, extracted text, and search consult the same visibility.

## Later

Electronic signature and external issuance as distinct events on a Version; Packages (versioned manifests of exact Versions) for Submissions; retention, holds, and disposition as a policy layer. All Phase 3.
