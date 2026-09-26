# Security

## Assets

The case history and Decisions (the legal record), Attribute value history, Document Versions and other Evidence, tenant isolation, credentials, and Policy texts (low sensitivity, high integrity).

## Trust boundaries

- **Deployment.** Nothing crosses deployments except signed Filings.
- **Organization.** RLS in the database, keyed by session settings the service sets.
- **Database roles.** The application connects as a login role granted `ofrecord_app` and sets that role per transaction. `ofrecord_app` cannot alter schema or grants and cannot update or delete append-only tables. `ofrecord_sql` reads tenant views only. Migrations run as the owner role in a separate process.
- **Engine.** Pure, no I/O, reachable only through the service.
- **Adapters.** Identity, email, storage, KMS, document sources, and model calls go through ports.

## Threats specific to this product

| Threat | Control | Proven by |
|---|---|---|
| Cross-tenant read via a missing `WHERE` | RLS keyed by session settings; not-found instead of forbidden | RLS suite: every table, every Actor kind, both edge kinds |
| Cross-tenant read via `query-sql` | separate role, views only, `set_config` revoked, parse gate | RLS suite through `query-sql` |
| Non-human Actor decides a review or approval | API refuses tokens; engine authority check by Requirement kind | engine tests; API test with an API token against `decide`, `reconfirm`, `waive-requirement`, `override-veto` |
| Ineligible or conflicted human decides | eligibility, authority, and separation-of-duties checks under the Case row lock | engine tests; racing-decision test |
| History or Decision tampering by the application | `REVOKE UPDATE, DELETE` on `case_history` and `audit_events`; `decisions` updatable only in `superseded_by_history_id` from null | schema suite as `ofrecord_app` |
| Attribute history rewrite | `UPDATE` grant on `active_until` only; trigger requires `NULL → value` and `active_until >= active_from` | schema suite |
| History tampering by a DBA | outside the application; platform audit logs, CMEK, sequence-gap check in the Audit package | residual, documented |
| Stolen or lingering session cookie | opaque random token stored as its SHA-256 hash; `HttpOnly`, `SameSite=Lax`, `Secure`; twelve-hour life; revoked at sign-out and unusable once the Member is removed; the ID token kept encrypted through the KMS port | sessions tests in the service; sign-in and sign-out through the API against Keycloak |
| Cross-site request forgery | form posts to `/api`, `/auth`, and `/email` must come from the public origin; JSON calls need CORS the app never grants | API tests with a form post from another origin, including the emailed decision page |
| Magic link replay or forwarding | 32 random bytes stored as their SHA-256 hash; bound to one Actor and one Assignment; used once, inside the decision's own transaction under the Case lock and then the link's row lock, which revokes the same person's other links for the Assignment; expires after thirty days and stops working when the Assignment closes or is reassigned, or the Member is removed or the Actor disabled, all checked again when the link is used; a use that loses a race or is refused is audited with its reason; opening the page or attaching a file from it never uses it, and an attach checks the link the same way under the same locks; the page names the intended recipient; `requireSignIn` and the profile floor require that recipient's own session | `magic-links.test.ts`, `email/attach.test.ts`, and `notifications.test.ts` in the service; the `/email` page tests in the API; the phone end-to-end test against Mailpit |
| Rendition or File visible when its Version is not | Renditions carry their Version's scope, enforced by trigger; Files are visible only to their uploader or through a visible Version, Rendition, or Audit package, so an Audit package's ZIP, stored by the System Actor, reaches its requester and every Member who reads its Project and no one else; `get-rendition` answers not found for a Version the caller cannot see | RLS suite over `renditions`, `files`, and `audit_packages`; `get-rendition` test across Organizations; `audit-package.test.ts` for the File as the requester and another Member |
| Hash-deduplication as a content-existence oracle | deduplication within one Organization only; an upload is confirmed only by the person who started it, once | upload test across Organizations; confirm tests for another person's upload and a second confirm |
| Hostile file parsed for its text | PDF parsed with pdfjs-dist (no eval path, no fonts loaded, nothing rendered) in a worker thread with its own heap limit, a time limit, and byte and page caps; a parse error, timeout, or exhausted memory answers unsupported and never retries; text formats decoded with invalid bytes replaced and NUL characters removed; extracted text capped | the document processing contract suite and the local adapter's timeout, byte cap, and page cap tests |
| Audit package shows more than its requester may see, or anything after its `as_of` | one Case in a Project the requester reads; the job generates only while the requester still holds `project.audit_package.generate`, and fails at once otherwise; every read is cut at `as_of`, and later state reads back to what it was; the PDF is rendered from self-contained HTML with a policy that forbids script and fetches, in a Chromium context with JavaScript off, offline, and every request aborted, one render at a time | `audit-package.test.ts` (Contributor refused, revoked grant, not found across Projects and Organizations); `determinism.test.ts` (as-of cuts); the PDF renderer contract suite (no script runs, nothing fetched) against Chromium |
| Oversized request bodies | 4 MB on `/api`, where files never pass; 64 KB on `/auth` and the emailed forms; 32 MB plus 64 KB for an emailed attachment; refused with 413 after the origin check | `app.test.ts` and the `/email` page tests in the API |
| Client understates an MCP write | confirmation text generated server-side from the registry template | API tests |
| Agent prompt injection via Case content (Phase 3) | Agents propose only; Review gate; bounded tools; Runs log prompts verbatim | Phase 3 |

Ordinary web-application controls (upload sniffing and size limits, webhook signing, dependency scanning) apply and are documented in the deployment kit's control statements, written against the NIST 800-53 High baseline, not here; the kit refers to the session and request-forgery rows above rather than restating them.

## Application audit log

`audit_events` records: sign-in success and failure and sign-out (`sign_in.succeeded`, `sign_in.failed`, `sign_out`); emailed-link issue, use, and rejection with its reason (`magic_link.issued`, `magic_link.used`, `magic_link.rejected`); Role grants and revocations; Member invitation and removal; refused commands with the rule that failed (`command_refused`); waivers and overrides with their reasons; Audit package generation (`audit_package.generated`, with the requester as Actor and the package's hashes) and exports; Process version saves (`process_version.saved`); settings changes; a job that ran out of attempts (`job_failed`) and work deferred to after a commit that then failed, such as removing duplicate bytes from storage (`after_commit_failed`), so nothing fails silently. Phase 2 adds Share and API token events. Exportable through `list-audit-events` and, in boundary profiles, to the customer's log sink. Retention is an Organization setting, never shorter than Case retention.

## Encryption and secrets

Per-tenant keys via CMEK where the platform supports it; TLS 1.2 minimum everywhere including internal hops; secrets injected from the platform secret manager through the KMS port; SHA-256 for files and package integrity; random secrets stored as SHA-256. Boundary profiles make no outbound calls other than those in the profile, and CI asserts it.

## Immutability test

```sql
SET ROLE ofrecord_app;
UPDATE case_history SET reason = 'edited' WHERE id = :any;          -- fails
DELETE FROM case_history WHERE id = :any;                             -- fails
UPDATE attribute_values SET value = '"x"' WHERE id = :any;          -- fails
UPDATE attribute_values SET active_until = now() WHERE id = :open;  -- succeeds once
UPDATE attribute_values SET active_until = NULL WHERE id = :closed; -- fails (trigger)
```

Then one line per append-only table asserting `UPDATE` and `DELETE` fail, and one per column-restricted table (`decisions`, `document_versions`, `comments`, `jobs`, `sessions`, `magic_links`, `notifications`, `pending_uploads`, `audit_packages`) asserting the permitted change succeeds once and every other change fails. First test in the schema suite; runs on every migration.
