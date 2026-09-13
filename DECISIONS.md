# Decisions

Choices not covered by a specification or ADR, with reasons. Newest first.

- **Toolchain pins.** TypeScript 6.0.3 rather than 7 until 7.1 restores the programmatic API tooling depends on; pnpm 11 rather than the weeks-old 12; Vitest 4.1 rather than the days-old 5; Vite 8. Revisit each at the next quarter.
- **Biome plus `turbo boundaries` instead of ESLint.** Biome cannot enforce package boundaries; Turborepo's boundaries command can, with no dependency. If it proves unreliable, `dependency-cruiser` replaces it.
- **The API runs TypeScript directly under Node 24.** No server build step; imports carry `.ts` extensions and use no erased-at-runtime syntax. One image copies sources and `node_modules`.
- **Runtime imports adopted with the scaffold,** each under ADR 0007: zod (winner-class); react, react-dom, TanStack Router, Start, Query, Form, Table, Virtual, DB (winner-class UI stack; Start is a release candidate pinned exactly); hono, `@hono/node-server`, `@hono/zod-openapi` (small tree, OpenAPI from zod 4); drizzle-orm, pg (Postgres driver is OS-scale; Drizzle 0.45 until 1.0 ships); Tailwind and shadcn's runtime pieces (radix-ui, class-variance-authority, cn, lucide-react, tw-animate-css, Geist under OFL) as the copy-in UI kit.
- **Known cost:** `@tanstack/react-start` and `@tanstack/react-form` list the Start Vite plugin as a runtime dependency, which drags Vite and its CSS minifier (lightningcss, MPL-2.0) into the web app's runtime tree. The served bundle is what ships; the license check allows lightningcss as unmodified build tooling. Revisit when Start reaches 1.0.
- **SSE invalidation is Phase 1.** One route that names what changed is what makes cached reads fresh; without it the read path polls.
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
