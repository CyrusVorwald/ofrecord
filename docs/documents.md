# Documents

A Document is a work product with a continuing identity across edits and formats; a File is one set of bytes; a Version is an immutable snapshot of a Document's content. A Version bound to a Case is one kind of Evidence. Decisions cite exact Versions, never "the latest file". Editing of files happens in the customer's own tools; the platform owns the submission boundary and provenance.

## Processing

A Version moves forward through `received` (bytes stored, hash computed), `processed` (content type accepted, Renditions requested; Phase 1 document types accept every content type, and the check against a type's `content_types` is Phase 2), and `ready`, or to `failed` with a reason. A Version records when it became ready, so a read `as_of` an instant takes the Document's current Version then as the newest one ready by that instant. `failed` is terminal; correction is a new Version. The Document's current Version moves only at `ready`, and only forward: a Version becomes current only when its number is higher than the current one's, so a slow job for an older Version never moves it back. Only a `ready` Version may be bound to a Case.

The processing job extracts the Version's text into a `text` Rendition when the format has text, then marks the Version ready. A format with no text in Phase 1 (office documents, images) is ready with no Rendition. When its attempts run out the Version is `failed` with the reason "The file could not be processed. Add it again as a new version.", a `document_version.failed` event, and a notice to its uploader. A file emailed back through the emailed page is processed at once, before the Case is locked: its bytes are stored, read back, hashed, and their text extracted outside any transaction, and the transaction that binds it only records the Version ready with that text. A file of a type the Requirement already has in full becomes a new Version of the Document bound there, so it supersedes the earlier binding; otherwise it becomes a new Document in the first entry of its type still short.

Text extraction is the document processing port. The local adapter reads text formats as UTF-8 and PDF through pdfjs-dist in a worker thread with its own memory limit, a time limit, and caps on bytes and pages, at most two threads at once; a file it cannot read, one over a cap, or one that runs out of time or memory is unsupported rather than retried. Extracted text is kept to a million characters without NUL characters. Extend's parse API is the planned hosted adapter (Phase 2, SaaS only).

An upload is reserved before its bytes arrive and confirmed once by the person who started it. One never confirmed is removed with its bytes by the worker an hour after its signed URL expires; a confirmed one's row goes then too, and its bytes stay with their File.

Renditions are derived from one Version and are never authoritative. A Check reads a Version through its `text` Rendition only, and a Version without one cannot be checked ([Assisted submission](assisted-submission.md)). Phase 1: extracted text. Phase 3: PDF conversion, thumbnails, accessible formats, embeddings, summaries.

## Sources

Every Version records where its bytes came from: `upload`, or a source provider with the external item id, external version or etag, and the account that fetched it. The document source port lists items a Member may see in the provider, fetches one exact external version, subscribes to change notifications, and optionally writes back a label or metadata. Adapters: Microsoft Graph (SharePoint and OneDrive, including GCC and GCC High), Google Drive, Box; the dev profile uses a local folder. Phase 1 ships the port's listing, current-version check, and exact-version fetch, the provenance columns, and the local adapter; subscriptions and write-back arrive with Graph in Phase 2 alongside Case mailboxes; Drive and Box by demand.

- Picking an item creates a Version from that exact external version. The platform never holds a working copy and never edits the source.
- A change notification, or a polled etag where a provider offers none, marks bound Versions stale. Phase 1 polls: every six hours per Organization, while any Document's current Version came from a provider, the worker asks the provider for the current version of each such item bound to an open Case. A changed or missing item records `source_changed_at` on the Version once and sends `document_version.stale` for each bound Evidence item. The first import starts the poll and it stops when nothing is left to check; a run that fails for good still schedules the next one.
- Write-back, where the profile enables it, labels the source item with the Case number and Version, and may deliver the audit package to a configured folder after closure. The platform never changes who can open the file in the source.

## Versions on Cases

- `add-evidence` is the only path from a Document onto a Case. It binds one ready Version, optionally toward a Requirement in a named role.
- A bound Version is **superseded** when a newer Version of the same Document is bound toward the same Requirement and role; the impact policy applies to Decisions that cited it. A bound Version is **stale** when the Document has a newer current Version not yet bound, or its item changed at the source after it was fetched; the evaluation reports it ("The quote changed after it was added to Budget review." or "The quote changed at its source after it was added to Budget review."; for Evidence bound toward no Requirement, "The quote changed after it was added." and "The quote changed at its source after it was added.") and Decisions are untouched. A read `as_of` an earlier instant counts a change at the source only from when the poll saw it. When the current Version moves, each Evidence item on an open Case bound to an earlier Version gets a `document_version.stale` event; binding reads the Version and the Document under a share lock, so a binding that commits while a newer Version is being processed is either told or bound stale from the start.
- An Evidence item reads as a person sees it in every channel: its file by kind and size (`file_text`, "PDF, 240 KB"), its version when the Document has more than one or it is stale (`version_text`, "Version 2, replaces version 1"), and, once a later item supersedes it, the engine's sentence (`superseded_sentence`, "The quote was replaced by a newer version.").
- Versions are never edited or removed. Archiving a Document hides it from new bindings and closes it to new Versions; existing Evidence is untouched.
- Structured work products such as memoranda and determinations may be authored inside the platform as Forms with rich-text fields, versioned by the same model and rendered as Renditions (Phase 3). There is no embedded file editor.

## Requirements over documents

A submission Requirement may require documents by type and role (schema in [Process definition](process-definition.md)). An entry matches Evidence toward the Requirement of that type whose role equals the entry's, or any role when the entry has none. The evaluation names each missing, stale, or superseded item by role, else by type: "The justification is missing." "The budget attachment changed after Budget review."

## Access

Visibility: [Tenancy and authorization](tenancy-and-authorization.md). Binding a Document to a second Case does not widen who can see the first, and viewing, download, extracted text, and search consult the same visibility. `get-rendition` answers not found for a Version the caller cannot see, as `get-document-version` does. Evidence reads name the Document only for a caller who can see it.

## Later

Electronic signature and external issuance as events on a Version; Packages (versioned manifests of exact Versions) for Filings; retention, holds, and disposition as a policy layer. Phase 3.
