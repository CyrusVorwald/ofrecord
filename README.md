# OfRecord

A system of record for reviews and approvals: any matter that must move through named people under rules someone else wrote, with evidence attached, where someone will later need to prove it happened correctly.

The test for every feature: does it help an organization run a review-and-approval process an auditor will accept? If not, it does not belong.

## Who it is for, in order

1. A corporate parent with many subsidiaries: purchasing approvals, subcontract approvals, compliance sign-offs, shareholder benefit programs.
2. Small organizations that receive federal grants and must monitor sub-recipients under 2 CFR 200.
3. US federal agency offices, deployed inside the agency's cloud boundary.
4. State and local governments administering pass-through federal funds.
5. Compliance-heavy commercial organizations: research compliance and IRB, regulated manufacturing.

## What it is not

Not a CRM, project management, chat, document editing, a general-purpose AI assistant, email or calendar ingestion, contact enrichment, or outbound email sequences. Editing of files happens in SharePoint, Drive, or Box; the platform owns the submission boundary and the record.

## How it works

A Case is a matter: a purchase request, a clearance, a subaward. A Process defines the Requirements a Case must satisfy, who may satisfy each, how they group into Stages, and which Milestones they enable. People discharge Requirements by making Decisions against exact Evidence under cited Policy versions. Every value ever set and every command ever applied is kept, so an auditor can see what was true and what was decided at any instant, and an Audit package reproduces it without editing.

## Deployment shapes

- Multi-tenant SaaS for commercial, tribal, and state and local customers.
- Single-tenant installs inside a federal agency's or defense component's own cloud boundary, under its authorization, with no outbound calls.
- A vendor-hosted government shape at FedRAMP High, later, once a sponsoring agency exists. The codebase and its control statements are built to the High baseline from the start so that path stays open.

## Developing

Node 24 and pnpm 11. `docker compose up -d` starts the three local services CI uses: Postgres for the schema, service, and API suites (`DATABASE_URL`); Keycloak as the development identity provider, realm `ofrecord` with users `admin`, `requester`, `reviewer`, and `approver` at `@example.com`, password `password`, console at http://localhost:8080 as `admin` / `admin` (`OIDC_ISSUER`); and Mailpit as the mail sink, inbox at http://localhost:8025 (`MAILPIT_URL`). `.env.example` holds every variable with its default; `pnpm dev` reads `.env`. After the migrations, `pnpm dev:seed` creates the `example` Organization with the four realm users invited, so `admin@example.com` can sign in at once, and grants the purchase request Roles on the Purchasing project: `requester` is Requester, `reviewer` is Finance and Legal, and `approver` is Approver. Run it again on an older database to add the Roles. `pnpm dev:demo` then signs the four realm users in once through the Keycloak admin API, so each is an active Member, and adds about thirty purchase requests at every stage, with documents, comments, and some overdue reviews, and a Subrecipient monitoring project with both subrecipient templates and four subrecipients from `dev/demo-subrecipients.json` and the sample package in `dev/documents/subrecipient` (`reviewer` is Grants manager, `approver` Finance director, `admin` Program officer) and a person at each subrecipient Avery Admin invited, who acts from emailed links: their open asks, among them Dana Reyes's returned Quarter 2 reports and Marisol Tan's Quarter 2 reports, wait in Mailpit, each link opening the page they send from without signing in; run on a new database without `pnpm dev:seed`, it names the Organization Kettle Basin Community Action Agency, so those emails come from it. The project watches single audits and starts each subrecipient's next audit year: the demo writes what the FAC answers for the sample to `.data/audit-filings.json` and runs the watch's first sweep, so start the server for it with `OFRECORD_AUDIT_FILINGS_FILE=.data/audit-filings.json` for its daily sweep to read the same, while a plain `pnpm dev` reads `dev/audit-filings.json`, the sample's UEIs with no filings; it runs the seed first and stops when the demo cases are already there. A production install creates its first Organization with `pnpm --filter @ofrecord/api create-organization`, which creates no project unless `--project` names one. A second checkout (a git worktree) runs beside the first with `pnpm dev:slot`, which claims the lowest free slot n, writes `.env` with ports 3000, 3001, and 3100 each raised by 10n and the databases `ofrecord_<n>` and `ofrecord_<n>_e2e`, and creates them; run the migrations against the new `DATABASE_URL`, and leave the one compose stack, started from any checkout, shared. The realm accepts the ports of slots 0 to 9. Keycloak imports the realm once, so after editing `dev/keycloak/ofrecord-realm.json` run `docker compose up -d --force-recreate keycloak`. Tests that need a service skip when its variable is unset and fail in CI. `pnpm test:e2e` builds the web app, and Playwright starts the production process on the slot's port (3100 + 10n, or `PORT`) against the migrated and seeded `DATABASE_URL`, runs the browser tests, and stops it; a server already on that port fails the run rather than being tested, so start a demo there after the run; the email approve test reads Mailpit at `MAILPIT_URL` and skips when it is unset outside CI. The Phase 1 exit walk (`e2e/phase-1-exit.spec.ts`) also needs `DATABASE_URL`, since it creates an Organization as an operator does; each run adds one, `exit-<marker>`, to the database, since an organization cannot be deleted. `pnpm --filter @ofrecord/adapter-chromium exec playwright-core install chromium-headless-shell` installs the PDF renderer, and `CHROMIUM_PATH` points its tests at it. `pnpm knip`, `pnpm quality`, and `pnpm size:report` run as CI does; `pnpm --filter @ofrecord/engine mutation` runs mutation testing, which takes minutes.

`pnpm ci:local` is the gate before pushing, since CI may be away (its runner minutes run out). It runs what `.github/workflows/ci.yml` runs, read from the workflow file, so the two never drift: the `checks` job against the slot's `DATABASE_URL` from `.env`, the browser tests against `<db>_e2e`, dropped and created again, then migrated and seeded, and the oracle when `go` is installed. It skips the steps that only make sense on a runner (the checkout, the setup actions, the cache, `docker compose up`) and lists each with its reason. A failed step runs once more alone, the browser tests only those that failed, and the summary marks each step pass, fail, flaky (failed, then passed alone), or skipped; it exits non-zero on any failure that is not flaky. `--from <step>` resumes at a step id (`checks.12`) or the first command containing the text, `--skip-e2e` is the quick pass, and `--list` prints the plan. The `git diff --exit-code` steps compare generated files against the index, so stage or commit first. `pnpm test:tools` runs the tools' own tests.

## Reading order

`docs/README.md` indexes the specifications. Start with the glossary, then the process definition and the Case model, then the rest as needed. Architecture decisions are in `docs/adr/`; smaller choices in `DECISIONS.md`; questions only the owner can answer in `OPEN_QUESTIONS.md`. The original build brief is kept in `docs/research/build-brief.md`; the specifications supersede it where they overlap.

Usability is the product; auditability is the substrate.
