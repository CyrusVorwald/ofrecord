# Decisions

Choices not covered by a specification or ADR, with reasons. Newest first.

- **Requirement is the user-facing word for an obligation.** Stage is the group of Requirements a Case is "in"; Milestone is the derived target. "Step" joins the banned list. The definition template stays in `process-definition.md`; how a live Case is evaluated and changed is `case-model.md`.
- **Evidence is the category; a Document Version is one kind.** Documents are identities; Versions are content; `add-evidence` is the only path onto a Case. Editing, co-authoring, comparison, and anchored comments stay outside the product. Signature, issuance, Packages, retention, and holds are Phase 3.
- **Phase 1 Renditions are extracted text only.** The PDF text extractor is imported under the adversarial-input reason and chosen in work package 8; office-to-PDF conversion waits for a converter decision.
- **Standards informed, not adopted.** Rule tables and tests follow a bounded subset of DMN 1.5; Stages, level-triggered dependencies, and discretionary Requirements follow CMMN 1.1; enforcement levels follow the Business Motivation Model. No notation, interchange, or engine from any of them; no conformance claimed.
- **Milestones can be lost.** A reached Milestone un-reaches when a Requirement it needs is reopened, returned, vetoed, or needs reconfirmation; history keeps both instants. Final Milestones end the Case and only `reopen-case` undoes that.
- **Impact defaults to reconfirm.** New Evidence superseding cited Evidence, fact changes, and reopened dependencies mark downstream Decisions as needing reconfirmation unless the definition says `keep`. A "judge materiality" option is deferred until a command exists to discharge it.
- **Sequencing is a dependency between Requirements, not a graph of steps.** Return and resubmit are commands that supersede Decisions and reopen named Requirements, so the engine has no loops to verify. Rejection is an Outcome effect, so a Case can end as rejected without route authority.
- **Dev-only Go dependency: `github.com/authzed/spicedb` v1.56.2** in `docs/research/authz/`, to run the authorization oracle. Not in any product image or SBOM.
- **Phase 1 built to the acceptance criteria first.** Work packages 1–8 in the Phase 1 plan satisfy the acceptance table; editors, Views, and SSO follow. Diagrams, escalation, delegation, condition algebra, duplicate linking, and the delta cursor are deferred to later phases.
- **Applicability replaces routing.** A Requirement applies when its condition on facts holds; the System evaluates applicability on every fact change, so no routing construct or Automation is needed.
- **Definitions reference by slug.** Roles by name, Forms, Policies, and Attributes by slug, so a definition is portable between Organizations and templates create the Roles they name.
- **A Decision row for every `decide` and `reconfirm`,** on every Requirement kind, so "every Decision is recorded" is literally true.
- **Requester visibility is not restricted in Phase 1.** A Member Role sees the whole Project. Per-requester visibility would need an ownership predicate in RLS; it is an open question.
- **Product name OfRecord.** Packages `@ofrecord/*`; database roles `ofrecord_app`, `ofrecord_sql`.
- **"Project" is the term.** Not "Program". One-word rename if a segment ever demands it.
- **Purchase thresholds are template data.** Tier boundaries and approver Roles live in the definition; per-segment variants of the purchase request template ship with different numbers.
- **Dev profile: Keycloak OIDC and Mailpit,** exercising the same ports as production adapters.
- **hono over fastify** on transitive-tree size. **exceljs behind an adapter;** SheetJS rejected (frozen npm distribution, unpatched vulnerabilities). **postal-mime** for MIME. **openid-client** for OIDC. **@modelcontextprotocol/sdk**, **ai** and **@ai-sdk/google-vertex** caged in the model gateway, **google-auth-library**, **playwright-core**, **drizzle-orm**, **pg**, **zod**, **OpenTelemetry**. Each fits one of the four import reasons.
- **Pre-ADR prototype set aside.** Implementation starts fresh from the specifications, with the schema owned by Drizzle definitions.
