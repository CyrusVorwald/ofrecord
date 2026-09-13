# Decisions

Choices not covered by a specification or ADR, with reasons. Newest first.

- **Federal delivery is sequenced.** Boundary installs first; the codebase and control statements are built to the FedRAMP High baseline; a vendor-hosted High shape follows a sponsoring agency, possibly through an authorized hosting platform (ADR 0005).
- **External editors are the editing surface.** SharePoint, OneDrive, Google Drive, and Box are integrated through a document source port; the platform owns the submission boundary and provenance and never holds a working copy. No embedded file editor. Structured work products may later be authored as Forms with rich-text fields.
- **Phase 1 Renditions are extracted text only.** No office-to-PDF conversion until a converter is chosen.
- **Evidence is the category; a Document Version is one kind.** Editing, co-authoring, comparison, and anchored comments stay outside the product.
- **Requirement is the user-facing word for an obligation.** "Step" is banned.
- **Rejection is an Outcome effect,** so a Case can end as rejected without route authority.
- **Rationale is optional on approvals and required on Return and Reject.** Reconfirmation is one tap.
- **Standards informed, not adopted:** DMN 1.5, CMMN 1.1, BMM. No notation, interchange, or engine; no conformance claimed.
- **Requester visibility is not restricted in Phase 1.** A Contributor Role sees the whole Project.
- **Product name OfRecord.** Packages `@ofrecord/*`; database roles `ofrecord_app`, `ofrecord_sql`.
- **"Project" is the term.** Not "Program".
- **Purchase thresholds are template data.** Tier boundaries and approver Roles live in the definition; per-segment template variants ship with different numbers.
- **Dev-only Go dependency: `github.com/authzed/spicedb` v1.56.2** in `docs/research/authz/`, to run the authorization oracle. Not in any product image or SBOM.
- **hono over fastify** on transitive-tree size. **exceljs behind an adapter;** SheetJS rejected (frozen npm distribution, unpatched vulnerabilities). Runtime imports are recorded here as each is adopted, with its reason under ADR 0007.
- **The prototype on branch `spike/pre-adr-prototype` is not a starting point.**
