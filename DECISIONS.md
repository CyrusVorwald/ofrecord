# Decisions

Choices not covered by a specification or ADR, with reasons. Newest first.

- **Dev-only Go dependency: `github.com/authzed/spicedb` v1.56.2** in `docs/research/authz/`, to run the authorization oracle. Not in any product image or SBOM.
- **Phase 1 built to the acceptance criteria first.** Work packages 1–8 in the Phase 1 plan satisfy the acceptance table; editors, Views, and SSO follow. Diagrams, escalation, compensation, committee voting, condition algebra, duplicate linking, and the delta cursor are deferred to later phases.
- **Route Steps replace Automation-completed routing.** Conditional routing is a Step kind the System completes on activation, so the purchase request template needs no Automation in Phase 1.
- **Definitions reference by slug.** Roles by name, Forms, Policies, and Attributes by slug, so a definition is portable between Organizations and templates create the Roles they name.
- **Nets must be safe.** A Step that can be re-entered while still waiting is a blocking finding. This makes "current activation" well defined and keeps verification tractable.
- **Decision rows for every Step completion.** `decisions` holds one row per completion, not only for decision Steps, so "every completed Step produces a Decision" is literally true.
- **Requester visibility is not restricted in Phase 1.** A Member Role sees the whole Project. Per-requester visibility would need an ownership predicate in RLS; it is an open question.
- **Product name OfRecord.** Packages `@ofrecord/*`; database roles `ofrecord_app`, `ofrecord_sql`.
- **"Project" is the term.** Not "Program". One-word rename if a segment ever demands it.
- **Purchase thresholds are template data.** Tier boundaries and approver Roles live in the definition; per-segment variants of the purchase request template ship with different numbers.
- **Dev profile: Keycloak OIDC and Mailpit,** exercising the same ports as production adapters.
- **hono over fastify** on transitive-tree size. **exceljs behind an adapter;** SheetJS rejected (frozen npm distribution, unpatched vulnerabilities). **postal-mime** for MIME. **openid-client** for OIDC. **@modelcontextprotocol/sdk**, **ai** and **@ai-sdk/google-vertex** caged in the model gateway, **google-auth-library**, **playwright-core**, **drizzle-orm**, **pg**, **zod**, **OpenTelemetry**. Each fits one of the four import reasons.
- **Pre-ADR prototype set aside.** Implementation starts fresh from the specifications, with the schema owned by Drizzle definitions.
