# Security

**Purpose.** What we protect, from what, with which mechanism, and how each mechanism is proven. This is a sketch sized for Phase 1; it grows into the control statements the deployment kit ships (ADR 0005). Terms are in the [glossary](glossary.md).

## Assets

| Asset | Why it matters |
|---|---|
| The firing log and Decisions | The legal record of who approved what. Tampering is the worst outcome. |
| Attribute value history | What was true when. Same standing. |
| Evidence files | Often contain financial or personal data of Parties. |
| Tenant isolation | A cross-Organization read is a breach regardless of content. |
| Credentials: sessions, API tokens, magic links | Each is a path to acting as someone. |
| Policy texts | Low sensitivity, high integrity: a changed Policy version changes what a Decision meant. |

## Trust boundaries

- **Deployment.** Everything inside one deployment trusts its own database. Nothing crosses deployments except signed Submissions (Phase 3).
- **Organization.** Enforced by RLS in the database ([Tenancy and authorization](tenancy-and-authorization.md)). The service layer sets the session context; the database enforces it.
- **Application role versus migration role.** `ofrecord_app` cannot alter schema or grants and cannot update or delete append-only tables. `ofrecord_sql` can only read tenant views. Migrations run as the owner role in a separate process.
- **Engine.** Pure, no I/O; it cannot be reached from outside except through the service layer.
- **Adapters.** Identity, email, storage, KMS, and model calls go through ports (ADR 0006). Unselected adapters are not in the boundary image.

## Threats and controls

| Threat | Control | Proven by |
|---|---|---|
| Cross-tenant read via a missing `WHERE` | RLS on every table keyed by session settings; not-found instead of forbidden | RLS suite: every table, every Actor kind, monitoring and ownership fixtures |
| Cross-tenant read via `query-sql` | Separate role, views only, same session settings, statement timeout | RLS suite runs each case through `query-sql` too |
| Cross-tenant read via the sync stream | Same views at the proxy | Parity suite (ADR 0003) |
| Non-human Actor completes a decision Step | API 403 for tokens; engine actor-kind guard with no configuration | Engine unit tests; API test with an Agent token against every decision endpoint |
| Ineligible human completes a decision Step | Eligibility and separation-of-duties guards in the engine, evaluated in one serializable transaction | Engine tests; concurrency test with two completions racing |
| Firing tampering by the application | `REVOKE UPDATE, DELETE` on `firing_log`, `decisions`, `audit_events` | Schema suite connects as `ofrecord_app` and asserts each statement fails |
| Attribute history rewrite | Column-level `UPDATE` grant on `active_until` only; trigger rejects `NULL → value → other` | Schema suite |
| Firing tampering by a DBA | Out of the application's control; mitigated by platform audit logs, CMEK, and the `sequence` gap check in the Audit package | Package integrity section; documented residual risk |
| Magic-link replay or forwarding | Single-use, bound to one Assignment or one portal session, 7-day expiry for tasks and 72 hours for decisions, invalidated on completion or reassignment, 256-bit random, stored hashed | Auth suite |
| Magic link used by the wrong person | Landing page names the intended recipient; decisions over a configured amount or on Steps marked `requireSignIn` demand an OTP to the same address | Auth suite; Process rule tested |
| Session fixation and CSRF | SameSite=Strict cookies, per-form CSRF token on server-rendered surfaces, Origin check on JSON endpoints | Auth suite |
| API token leakage | Tokens shown once, stored hashed, scoped to a permission subset, expiring, revocable; `last_used_at` visible | Auth suite |
| OAuth client impersonation (MCP) | OAuth 2.1 with PKCE, client allowlist per Organization, channel recorded per firing | Auth suite |
| Prompt injection via Case content into an Agent (Phase 3) | Agents propose only; Review gate; tool set bounded; Runs log prompts verbatim | Phase 3 |
| Malicious file upload | Content-type sniffing, size limits, scan status gate before download, no inline rendering of untrusted HTML | Upload suite |
| Denial through verification | Exploration cap; verification runs in a worker with a timeout | Engine tests at the cap |
| Webhook secret exposure | HMAC signature with per-subscription secret; secret shown once | Webhook suite |
| Supply chain | Dependency doctrine and pinned ledger (ADR 0007); SBOM per release; FIPS-capable distroless images | CI: license and tree checks |

## Application audit log

`audit_events` records what the firing log does not. It has the same append-only grants. Kinds in Phase 1:

| Kind | Detail |
|---|---|
| `signin.succeeded`, `signin.failed` | Actor, method, IdP issuer, IP, user agent |
| `magic_link.issued`, `magic_link.used`, `magic_link.rejected` | Purpose, Assignment, reason |
| `api_token.created`, `api_token.used`, `api_token.revoked` | Scopes; `used` is sampled to one row per token per hour |
| `role.granted`, `role.revoked`, `member.invited`, `member.removed` | |
| `share.granted`, `share.revoked` | Scope snapshot |
| `guard_rejected` | Case, Step, Actor, which guard, plain-language reason |
| `audit_package.generated`, `export.created` | Inputs, `as_of`, hash |
| `process_version.saved` | Version, report summary, source |
| `settings.changed` | Which setting, old and new |

Both this log and the platform's audit logs are exportable: `GET /api/v1/audit-events` (Org Admin, `org.audit.read`) with cursor pagination and `as_of`, plus a scheduled export to the customer's log sink in boundary profiles. Retention follows the Organization's setting, minimum seven years, never shorter than Case retention.

## Encryption and secrets

- At rest: per-tenant keys via CMEK where the platform supports it; object storage keys per Organization; database encryption per platform.
- In transit: TLS 1.2 minimum, 1.3 preferred; internal hops inside the boundary also TLS.
- Secrets: never in the image or the repo; injected from the platform secret manager through the KMS port; rotated per profile policy.
- Hashing: SHA-256 for files and package integrity; Argon2id for anything password-like (portal accounts, if enabled); tokens are random and stored as SHA-256.
- No call-home in boundary profiles: no telemetry, no update checks, no license server (ADR 0005). CI asserts that boundary images contain no outbound endpoints other than those in the profile.

## Immutability, restated as a test

```sql
SET ROLE ofrecord_app;
UPDATE firing_log SET outcome = 'Approve' WHERE id = :any;        -- must fail: permission denied
DELETE FROM firing_log WHERE id = :any;                            -- must fail
UPDATE attribute_values SET value = '"x"' WHERE id = :any;         -- must fail
UPDATE attribute_values SET active_until = now() WHERE id = :open; -- succeeds once
UPDATE attribute_values SET active_until = NULL WHERE id = :closed;-- must fail (trigger)
```

This block is the schema suite's first test and runs on every migration.

## Related

- [Tenancy and authorization](tenancy-and-authorization.md), [Data model](data-model.md), [API surface](api-surface.md), [Deployment profiles](deployment-profiles.md)
- ADR 0001, ADR 0003, ADR 0005, ADR 0006, ADR 0007
