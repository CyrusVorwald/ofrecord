# Documents

A Document is a work product with a continuing identity across edits and formats; a File is one set of bytes; a Version is an immutable snapshot of a Document's content. A Version bound to a Case is one kind of Evidence. Decisions cite exact Versions, never "the latest file". Editing of files happens in the customer's own tools; the platform owns the submission boundary and provenance.

## Processing

A Version moves forward through `received` (bytes stored, hash computed), `processed` (content type confirmed against the document type, Renditions requested), and `ready`, or to `failed` with a reason. `failed` is terminal; correction is a new Version. The Document's current Version moves only at `ready`. Only a `ready` Version may be bound to a Case. Abandoned uploads are cleaned up by a job.

Renditions are derived from one Version and are never authoritative. Phase 1: extracted text. Phase 3: PDF conversion, thumbnails, accessible formats, embeddings, summaries.

## Sources

Every Version records where its bytes came from: `upload`, or a source provider with the external item id, external version or etag, and the account that fetched it. The document source port lists items a Member may see in the provider, fetches one exact external version, subscribes to change notifications, and optionally writes back a label or metadata. Adapters: Microsoft Graph (SharePoint and OneDrive, including GCC and GCC High), Google Drive, Box; the dev profile uses a local folder. Phase 1 ships the port's listing, current-version check, and exact-version fetch, the provenance columns, and the local adapter; subscriptions and write-back arrive with Graph in Phase 2 alongside Case mailboxes; Drive and Box by demand.

- Picking an item creates a Version from that exact external version. The platform never holds a working copy and never edits the source.
- A change notification, or a polled etag where a provider offers none, marks bound Versions stale.
- Write-back, where the profile enables it, labels the source item with the Case number and Version, and may deliver the audit package to a configured folder after closure. The platform never changes who can open the file in the source.

## Versions on Cases

- `add-evidence` is the only path from a Document onto a Case. It binds one ready Version, optionally toward a Requirement in a named role.
- A bound Version is **superseded** when a newer Version of the same Document is bound toward the same Requirement and role; the impact policy applies to Decisions that cited it. A bound Version is **stale** when the Document has a newer current Version not yet bound; the evaluation reports it and Decisions are untouched.
- Versions are never edited or removed. Archiving a Document hides it from new bindings and closes it to new Versions; existing Evidence is untouched.
- Structured work products such as memoranda and determinations may be authored inside the platform as Forms with rich-text fields, versioned by the same model and rendered as Renditions (Phase 3). There is no embedded file editor.

## Requirements over documents

A submission Requirement may require documents by type and role (schema in [Process definition](process-definition.md)). An entry matches Evidence toward the Requirement of that type whose role equals the entry's, or any role when the entry has none. The evaluation names each missing, stale, or superseded item by role, else by type: "The justification is missing." "The budget attachment changed after Budget review."

## Access

Visibility: [Tenancy and authorization](tenancy-and-authorization.md). Binding a Document to a second Case does not widen who can see the first, and preview, download, extracted text, and search consult the same visibility.

## Later

Electronic signature and external issuance as events on a Version; Packages (versioned manifests of exact Versions) for Filings; retention, holds, and disposition as a policy layer. Phase 3.
