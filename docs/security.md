# Security

## Assets

The firing log and Decisions (the legal record), Attribute value history, Evidence files, tenant isolation, credentials, and Policy texts (low sensitivity, high integrity).

## Trust boundaries

- **Deployment.** Nothing crosses deployments except signed Submissions.
- **Organization.** Enforced by RLS in the database; the service sets session context, the database enforces it.
- **Database roles.** `ofrecord_app` cannot alter schema or grants and cannot update or delete append-only tables. `ofrecord_sql` reads tenant views only. Migrations run as the owner role in a separate process.
- **Engine.** Pure, no I/O, reachable only through the service.
- **Adapters.** Identity, email, storage, KMS, and model calls go through ports; unselected adapters are not built into boundary images.

## Threats specific to this product

| Threat | Control | Proven by |
|---|---|---|
| Cross-tenant read via a missing `WHERE` | RLS keyed by session settings; not-found instead of forbidden | RLS suite: every table, every Actor kind, both edge kinds |
| Cross-tenant read via `query-sql` | separate role, views only, `set_config` revoked, parse gate | RLS suite through `query-sql` |
| Non-human Actor completes a decision Step | API refuses tokens; engine actor-kind guard | engine tests; API test with an API token against every decision endpoint |
| Ineligible or conflicted human completes a decision Step | eligibility and separation-of-duties guards under the Case row lock | engine tests; racing-completion test |
| Firing tampering by the application | `REVOKE UPDATE, DELETE` on `firing_log`, `decisions`, `audit_events` | schema suite as `ofrecord_app` |
| Attribute history rewrite | `UPDATE` grant on `active_until` only; trigger requires `NULL → value` and `active_until >= active_from` | schema suite |
| Firing tampering by a DBA | outside the application; platform audit logs, CMEK, sequence-gap check in the Audit package | residual, documented |
| Magic link replay or forwarding | single use, bound to one Assignment, expiring, invalidated on completion or reassignment, stored hashed; landing page names the intended recipient; `requireSignIn` for Steps that need it | auth suite |
| Client understates an MCP write | confirmation text generated server-side from the registry template | API tests |
| Agent prompt injection via Case content (Phase 3) | Agents propose only; Review gate; bounded tools; Runs log prompts verbatim | Phase 3 |

Ordinary web-application controls (CSRF, session handling, upload sniffing and size limits, webhook signing, dependency scanning) apply and are documented in the deployment kit's control statements, not here.

## Application audit log

`audit_events` has the same grants as the firing log and records: sign-in success and failure; magic-link issue, use, rejection; Role grants and revocations; Member invitation and removal; rejected Step completions with the rule that failed; Audit package generation and exports; Process version saves; settings changes. Phase 2 adds Share and API token events. Exportable through `list-audit-events` and, in boundary profiles, to the customer's log sink. Retention is an Organization setting, never shorter than Case retention.

## Encryption and secrets

Per-tenant keys via CMEK where the platform supports it; TLS 1.2 minimum everywhere including internal hops; secrets injected from the platform secret manager through the KMS port; SHA-256 for files and package integrity; random secrets stored as SHA-256. Boundary profiles make no outbound calls other than those in the profile, and CI asserts it.

## Immutability test

```sql
SET ROLE ofrecord_app;
UPDATE firing_log SET outcome = 'Approve' WHERE id = :any;         -- fails
DELETE FROM firing_log WHERE id = :any;                             -- fails
UPDATE attribute_values SET value = '"x"' WHERE id = :any;          -- fails
UPDATE attribute_values SET active_until = now() WHERE id = :open;  -- succeeds once
UPDATE attribute_values SET active_until = NULL WHERE id = :closed; -- fails (trigger)
```

First test in the schema suite; runs on every migration.
