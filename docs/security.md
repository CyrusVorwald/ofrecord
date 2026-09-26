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
| Cross-site request forgery | form posts to `/api` and `/auth` must come from the public origin; JSON calls need CORS the app never grants | API test with a form post from another origin |
| Magic link replay or forwarding | single use, bound to one Assignment, expiring, invalidated on completion or reassignment, stored hashed; landing page names the intended recipient; `requireSignIn` for Requirements that need it | auth suite |
| Rendition or File visible when its Version is not | Renditions carry their Version's scope, enforced by trigger; Files are visible only to their uploader or through a visible Version or Rendition | RLS suite over `renditions` and `files` |
| Hash-deduplication as a content-existence oracle | deduplication within one Organization only | upload test across Organizations |
| Client understates an MCP write | confirmation text generated server-side from the registry template | API tests |
| Agent prompt injection via Case content (Phase 3) | Agents propose only; Review gate; bounded tools; Runs log prompts verbatim | Phase 3 |

Ordinary web-application controls (upload sniffing and size limits, webhook signing, dependency scanning) apply and are documented in the deployment kit's control statements, written against the NIST 800-53 High baseline, not here; the kit refers to the session and request-forgery rows above rather than restating them.

## Application audit log

`audit_events` records: sign-in success and failure and sign-out (`sign_in.succeeded`, `sign_in.failed`, `sign_out`); magic-link issue, use, rejection; Role grants and revocations; Member invitation and removal; refused commands with the rule that failed (`command_refused`); waivers and overrides with their reasons; Audit package generation and exports; Process version saves (`process_version.saved`); settings changes; a job that ran out of attempts (`job_failed`) and work deferred to after a commit that then failed, such as removing duplicate bytes from storage (`after_commit_failed`), so nothing fails silently. Phase 2 adds Share and API token events. Exportable through `list-audit-events` and, in boundary profiles, to the customer's log sink. Retention is an Organization setting, never shorter than Case retention.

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

Then one line per append-only table asserting `UPDATE` and `DELETE` fail, and one per column-restricted table (`decisions`, `document_versions`, `comments`, `jobs`) asserting the permitted change succeeds once and every other change fails. First test in the schema suite; runs on every migration.
