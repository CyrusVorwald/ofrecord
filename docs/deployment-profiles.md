# Deployment profiles

One codebase; installations differ only by configuration. A profile selects an adapter for every port and fixes the allowed-service list for the boundary. Named providers are current selections.

## Shapes

| Shape | Tenancy | Operated by | Authorization |
|---|---|---|---|
| SaaS | many Organization trees | vendor, on Google Cloud | vendor security program |
| State and local single-tenant | one tree | vendor or customer | customer review |
| Federal civilian boundary | one tree | agency cloud team, from the deployment kit | agency ATO change process |
| DoD IL5 boundary | one tree | component, from the deployment kit | component ATO; IL5 service list |
| Government SaaS (later) | many trees | vendor, or an authorized hosting platform, on Assured Workloads | FedRAMP High through a sponsoring agency |

A boundary install calls nothing outside its boundary and may have no model ([ADR 0005](adr/0005-agency-boundary-delivery.md), sections 4 and 7). It keeps everything that needs no model ([ADR 0005](adr/0005-agency-boundary-delivery.md), section 7): the record; permission rules and Drafts, with the floor no rule loosens (2); typed references, filters, and working text (2); and the fixed rule (2), which satisfies a Requirement with no model and no permission rule (ADR 0002, section 7). The customer's own agent may connect inward as an outside client once the Organization allows it, and drafts as every outside client does (2). Of the README's test, "faster" is weaker there; "provable" is whole.

## Ports and adapters

| Port | Dev | SaaS | State and local | Federal civilian | IL5 |
|---|---|---|---|---|---|
| Identity (Members) | OIDC (Keycloak) | WorkOS via OIDC (SAML termination, SCIM) | Entra ID or Okta via OIDC broker | agency IdP via OIDC (PIV/CAC behind it) | component IdP (CAC) |
| Identity (External Participants) | magic links | magic links | magic links | agency-approved magic links or agency IdP | rarely enabled |
| Email out | Mailpit | Postmark or SES | customer M365 via Graph, or system domain | agency M365 via Graph | agency relay |
| Email in | Mailpit | system mailboxes | Graph-subscribed mailboxes | agency mailboxes | agency mail |
| Storage | local | GCS | GCS, CMEK | in-boundary GCS, CMEK | IL5 storage |
| KMS | local key | Cloud KMS | Cloud KMS, customer-managed | agency KMS | component KMS |
| Document sources | local folder | Graph, Drive, Box | Graph (customer tenant) | Graph (agency tenant) | Graph (component tenant) |
| Document processing | local | local, Extend later | local | local | local |
| PDF renderer | Chromium headless shell | Chromium headless shell | Chromium headless shell | Chromium headless shell | Chromium headless shell |
| Model: text (3) | none | Vertex, US multi-region, zero retention | Vertex or none | agency-authorized endpoint or none | component endpoint or none |
| Model: typed decisions (A) | fixture, an endpoint, `jev` or `claude` with a key | `claude` (Claude Haiku 5.5, Anthropic, `us`) once zero retention is arranged through sales, `jev` once its terms are in writing, or none | customer-authorized endpoint or none | agency-authorized endpoint or none | component endpoint or none |
| Audit filings (Phase 2) | file | FAC `api.fac.gov`, or file | file | file | file |
| Logs | stdout | Cloud Logging via OTel | customer sink | agency SIEM via OTel | component SIEM |

Every AI feature reports "unavailable in this deployment" when no model adapter is selected. The model port is one port with two methods, each served by the adapter the profile selects for it: text completion (Phase 3), with tool calls, which serves the assistant and the Agents OfRecord runs ([ADR 0009](adr/0009-model-gateway.md), section 2), and typed decisions (A), which answer the Checks of [Assisted submission](assisted-submission.md). With no typed-decision adapter, Checks are unavailable and the product works on its deterministic rules. With no text adapter there is no assistant and no hosted Agent, and the product says so (3). A `vertex` adapter takes the platform's IAM, with a token from the metadata server, so no key is held for it. Outside clients, an MCP client or an OAuth client over REST, bring their own model, which the profile does not govern, so the service holds their writes to its own rules (2). The application consumes OIDC only: one relying-party adapter (`packages/adapters/oidc`, on `oauth4webapi`) serves every profile, and Keycloak is the provider behind it in development. In SaaS the provider behind it is WorkOS, which terminates SAML and serves SCIM outside the process and the SBOM; a boundary profile signs in directly against the agency's or component's own IdP, with nothing external in the path. No SCIM endpoint is built into the product: WorkOS serves SCIM in SaaS, and a boundary profile provisions Members from OIDC claims ([Backlog](backlog.md), SSO). The remaining development adapters (`packages/adapters/local`) are Mailpit over its HTTP API, files on the local disk, one AES-256-GCM key on the local disk with secrets from the environment, a folder on the local disk as the document source, a JSON file of audit filings in the port's own shape keyed by UEI, and text extraction on the local machine (text formats as they are, PDF through pdfjs-dist in a worker thread with memory, time, byte, and page limits). The PDF renderer (`packages/adapters/chromium`, on `playwright-core`) prints the Audit package's HTML in Chromium's headless shell, in the worker, for every profile: the browser starts on the first render, runs one render at a time in a fresh context with JavaScript off, offline, and every request aborted, and is started with flags that turn off background traffic, extensions, and updates. The worker image carries the headless shell (`playwright-core install --with-deps chromium-headless-shell`) and sets `CHROMIUM_PATH`; a deployment without it still starts, and its packages with a PDF fail with a plain reason while JSON and CSV packages generate.

The PDF renderer runs in a worker image on a slim glibc base with fontconfig and the Liberation and DejaVu fonts, which is not distroless; the API image stays distroless (ADR 0004, section 2). Chromium opens no network connection: every request is refused, and a proxy to a closed port catches any that slip past, so its TLS module is never used and the FIPS posture rests on the API image and the database driver. The choice of image base is Phase 4 packaging. The local text extraction serves every profile in Phase 1; Extend's parse API is the planned SaaS adapter (Phase 2), offered with a VPC option but no FedRAMP path, so it is never selected in a boundary profile. Magic links, inbound mail, and logs select no adapter in Phase 1: magic links are built in the service, inbound mail is Phase 2, and logs go to stdout.

Ports are written to the core's needs, not to a provider: identity begins and completes a sign-in and returns the validated issuer and subject; email sends one message; storage stores, reads, and deletes an object and signs upload and download URLs, whose uploads it takes once, of their content type and size, until they expire; keys encrypt and decrypt with a bound context and hand out secrets; a document source lists items, reports an item's current version, and fetches one exact version; the model port's typed decisions (A) take a state and typed questions and answer one typed answer per question with a probability or value, a confidence, the model's name and version, and usage, or answer unsupported; document processing extracts a file's text or answers unsupported; the PDF renderer prints one self-contained HTML document to a PDF of a given page size, with a header and footer on every page, and fetches nothing; audit filings answer a UEI's single audits with a fiscal year end on or after a day, newest first, one per fiscal year end, each with its report id, its fiscal year end, the day the registry first accepted it, its entity type, its federal expenditures, and the assistance listings that carry findings, in `NN.NNN` form, sorted and unique. A resubmission changes a filing's report id and never its day of acceptance, so it cannot move a deadline counted from acceptance (2 CFR 200.521(d)). A UEI the registry does not know answers an empty list, since absence is a fact. A malformed UEI or day is refused `invalid_input` before any call, and no message names the UEI. Bodies travel as web streams, so a File never sits in memory twice, and every adapter that judges expiry takes the clock, so signed-URL tests are deterministic. Storage, keys, document sources, document processing, the PDF renderer, typed decisions (A), and audit filings have contract suites in `packages/ports/src/testing` that every adapter runs, checked by `pnpm adapter-contracts`. Identity is proven against a fake provider in the adapter's tests and against Keycloak; email against Mailpit. The clock is a port for testability and lives in the loader.

## Allowed services

| Class | SaaS | Federal civilian | IL5 |
|---|---|---|---|
| Compute | Cloud Run or GKE | GKE or Cloud Run in Assured Workloads | GKE in IL5 boundary |
| Database | Cloud SQL for Postgres, optional read replica | Cloud SQL for Postgres | Cloud SQL for Postgres |
| Object storage, keys, secrets | GCS, Cloud KMS, Secret Manager | same, CMEK | same, CMEK |
| Model | Anthropic `api.anthropic.com`, `claude-haiku-5-5`, `us`; TypeSafe `api.typesafe.ai`, `jev-1.13.0`, `us`; Vertex for text (3) | Vertex in boundary, if authorized; an authorized endpoint in boundary for typed decisions (A) | same |
| Public registries (Phase 2) | FAC `api.fac.gov` | none | none |
| Identity | WorkOS | none external | none external |
| Email | Postmark or SES | agency M365 | agency mail |
| Observability | Cloud Logging, Cloud Trace | OTel to agency sink | OTel to component sink |

Adding a service to any column is a recorded decision. The optional read replica isolates `query-sql` ([Tenancy and authorization](tenancy-and-authorization.md), `query-sql`) and is the first relief if Postgres, which holds every data concern ([ADR 0004](adr/0004-modular-monolith-on-postgres.md)), becomes the point of contention.

The profile's allowed-service list is the one source of truth for where the API may call (ADR 0006, sections 5 and 6). It holds the typed-decision providers `jev` and `claude` and the registry `fac` (ADR 0010), and in Phase 3 the text completion provider the assistant and hosted Agents call ([ADR 0009](adr/0009-model-gateway.md), section 2); a boundary's `endpoint` host joins it with Phase 4's outbound-call assertion, and the other services the API calls, identity, email, and the metadata server, are governed by the table above until then. The loader refuses to start an adapter whose host, pinned model, or region the profile does not list. The network refuses every other destination: in SaaS, egress rules built from the list and the table; in a boundary, the boundary's own controls.

## Profile file

A profile is a committed JSON file, since a YAML parser would be a dependency for a trusted configuration file, under `apps/api/profiles`, selected by `OFRECORD_PROFILE` (a name, or a path ending in `.json`) and validated at startup. It names its shape (`dev`, `saas`, `state-local`, `federal-civilian`, or `il5`) and its `organization_mode` (`multi-tree` for many Organization trees, `single-tree` for one, which then requires `OFRECORD_ORGANIZATION`; the file sets it whatever its shape), selects an adapter for every port, and sets the defaults; where each adapter points comes from the environment (below) or is pinned in the adapter. The shape says which typed-decision adapters the file may select and fills the defaults it leaves out (Checks per shape). It also says which audit filings adapters the file may select: any in dev, `fac`, `file`, or `none` in SaaS, and `file` or `none` in every other shape, since a boundary calls nothing outside it. A profile is of shape `dev` exactly when it is named `dev`, so no other profile borrows the dev allowances or the dev secrets.

```json
{
  "profile": "federal-civilian",
  "shape": "federal-civilian",
  "organization_mode": "single-tree",
  "adapters": {
    "identity": "oidc",
    "identity_external": "magic-link",
    "email_out": "graph",
    "email_in": "graph",
    "storage": "gcs",
    "kms": "cloud-kms",
    "document_sources": ["graph"],
    "document_processing": "local",
    "pdf_renderer": "chromium",
    "model_text": "none",
    "model_decisions": "endpoint",
    "logs": "otel"
  },
  "allowed_services": { "model_decisions": [] },
  "defaults": {
    "require_sign_in_for_decisions": true,
    "mcp_tier4_enabled": false
  }
}
```

Adapter names, per port: identity `oidc`; identity_external `magic-link`, `none`; email_out `mailpit`, `postmark`, `ses`, `graph`, `smtp`; email_in `mailpit`, `graph`, `none`; storage `local`, `gcs`; kms `local`, `cloud-kms`; document_sources `local`, `graph`, `drive`, `box`; document_processing `local`, `extend`; pdf_renderer `chromium`; model_text `none`, `vertex`, `endpoint`; logs `stdout`, `otel`. The assisted submission slice (A) adds `adapters.model_decisions`, required, with the names `none`, `fixture`, `jev`, `claude`, and `endpoint`, and three optional defaults: `checks_ceiling` (`off`, `advise`, `require`, or `decide`; the shape's when left out, and allowed above it), `checks_timeout_ms` (100 to 30000; 2000 when left out), and `checks_sample_rate` (0 to 1; 0.1 when left out). The single audit watch (Phase 2, [ADR 0010](adr/0010-public-registries.md), section 1) adds `adapters.audit_filings`, `none` when left out, with the names `none`, `file`, and `fac`, and `allowed_services.audit_filings`, each entry `{ adapter, host }` matched on host, with the key `fac-key` through the KMS port. Phase 3 adds the optional default `agents_ceiling` (`off`, `draft`, `rules`, or `auto`; the shape's when left out, and allowed above it; Agents per shape) and the default `assistant_enabled` (Defaults per shape), each joining the file with what reads it. A name the file may use but the build does not include refuses to start. `allowed_services.model_decisions` lists where `jev` and `claude` may call, each entry `{ adapter, host, model, region }`: the adapter, its provider's host name with no scheme, port, or path, the pinned model, and the region (`us` for now); a `claude` entry also requires `credentials`, `federation` or `key`. A profile that selects `jev` or `claude` without an entry for it refuses to start, and so does one that lists an adapter it does not select or its shape does not allow. Phase 1 ships the loader and the `dev` profile; other profiles arrive with their adapters (roadmap; Phase 4 for the boundary shapes). Unselected adapters are excluded from the image at build time (Phase 4).

### Defaults per shape

A profile file sets `require_sign_in_for_decisions` and `mcp_tier4_enabled` (2) itself, the dev profile false and true, and sets `assistant_enabled` (3), on in dev and SaaS and off in every shape the customer runs until an Organization turns it on; the shape fills only `identity_external` (below), the Checks defaults (Checks per shape), and `agents_ceiling` (3; Agents per shape). Each is the default of an Organization setting. Sign-in to decide from an emailed link is a floor a Requirement may raise and never lower (`requireSignIn`), and an emailed page renders on a GET and records a Decision only on a POST ([Security](security.md)). `require_sign_in_for_decisions` binds Members. An External Participant acts from a link where `identity_external` is `magic-link`; `none` refuses invitations, asks no participant, so a Party's Requirement waits on no one until its escalation asks, answers existing links as no longer working, and drops their notices (2). `identity_external` may be left out of a profile file, which takes its shape's: `magic-link` for dev, SaaS, and state and local, `none` for federal civilian and IL5, where an approving agency sets `magic-link` itself. A client, over MCP or as a Member over REST, never decides a review or approval: it drafts one, and the person confirms it in their own web session, from their own emailed link, or on their own card; with `mcp_tier4_enabled` off a client cannot draft one at all ([API and MCP surface](api-surface.md), MCP; [ADR 0013](adr/0013-people-and-agents-decide.md), sections 2, 3, and 5). The assistant's other Organization settings take no default from the profile: `disclose_assistant_drafting` (2) and `assistant_send_in_conversation` (later) are off in every deployment until an administrator turns them on (ADR 0013, sections 5 and 7). `retention_years` counts from the day a Case ends; none keeps everything until an administrator sets a period, and the product imposes no floor ([Security](security.md), Retention). No profile file carries `retention_years` yet: the field joins the file with the purge that reads it (roadmap Phase 3), and until then every deployment keeps everything, the dev default. A rate limit switch and a call-home switch join the defaults the same way, with what reads them.

### Environment

Defaults apply to the `dev` profile only. Every other profile must set each variable below; only `OFRECORD_ORGANIZATION` (unless single-tree), `CHROMIUM_PATH`, `MODEL_DECISIONS_URL` (unless `model_decisions` is `endpoint`), `OFRECORD_SECRET_JEV_KEY` (unless it is `jev`), `OFRECORD_SECRET_ANTHROPIC_KEY` (unless it is `claude` and the entry names `key`), `OFRECORD_AUDIT_FILINGS_FILE` (unless `audit_filings` is `file`), the `ANTHROPIC_` settings (unless the `claude` entry names `federation`), and `PORT`, `NODE_ENV`, and `WEB_DIST`, which the server's start reads with the same defaults in every profile, may be left unset. An `http:` issuer is accepted in `dev` only; any other profile refuses to start on one. Relative directories resolve from the repository root. `pnpm dev` reads `.env` at the repository root. The database login role must be a member of `ofrecord_app`: the service sets that role at the start of every transaction.

| Variable | Default (dev profile) | Read by |
|---|---|---|
| `OFRECORD_PROFILE` | `dev` | the loader |
| `DATABASE_URL` | the compose Postgres | the service, the worker, and the event stream's listener |
| `OFRECORD_PUBLIC_URL` | `http://localhost:3000` | signed storage URLs, the sign-in callback, emailed links, the origin form posts must come from |
| `OFRECORD_ORGANIZATION` | `example` | the Organization a sign-in uses when the request names none; required for a single tree |
| `OFRECORD_DATA_DIR` | `.data` | local storage objects and the local key |
| `OFRECORD_DOCUMENTS_DIR` | `dev/documents` | the local folder document source |
| `OFRECORD_AUDIT_FILINGS_FILE` | `dev/audit-filings.json`, the sample's UEIs with no filings; `pnpm dev:demo` writes `.data/audit-filings.json`, which a server started for the demo names here; required when `audit_filings` is `file`, and refused at startup when no file is there | the `file` adapter for audit filings, read on each lookup |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID` | the dev Keycloak realm, `ofrecord-web` | the OIDC adapter |
| `OFRECORD_SECRET_<NAME>` | dev defaults for `oidc-client-secret` and `storage-signing` | secrets through the KMS port |
| `MAILPIT_URL`, `EMAIL_FROM` | `http://localhost:8025`, `OfRecord <no-reply@ofrecord.local>` | the Mailpit adapter |
| `MODEL_DECISIONS_URL` (A) | unset; required when `model_decisions` is `endpoint`, and https outside `dev` | the `endpoint` adapter, with the secret `model-decisions-key` |
| `OFRECORD_SECRET_JEV_KEY` (A) | unset | the `jev` adapter, as the secret `jev-key` |
| `OFRECORD_SECRET_ANTHROPIC_KEY` (A) | unset | the `claude` adapter, as the secret `anthropic-key`, when its entry names `key` |
| `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`, `ANTHROPIC_WORKSPACE_ID`, `ANTHROPIC_IDENTITY_AUDIENCE` (A) | unset; required when the `claude` entry names `federation`; `ANTHROPIC_WORKSPACE_ID` alone is read with `key` too, for a key scoped to a person | the `claude` adapter's token exchange, and the workspace a key names |
| `PORT` | `API_PORT`, the checkout's slot in `.env`, else 3001 | the HTTP listener, as a host or CI sets it |
| `NODE_ENV` | unset; `production` serves the built web app in the same process | the server's start |
| `WEB_DIST` | unset: `apps/web/dist` | where `NODE_ENV=production` serves the built web app from |
| `CHROMIUM_PATH` | unset: the headless shell `playwright-core install` placed in its cache (playwright-core never downloads a browser itself) | the Chromium PDF renderer; points at the image's headless shell |

### Signed URLs in the local adapter

Object stores sign URLs on their own hosts. The local storage adapter has no host, so it serves its own under `/storage/` on the API process: the URL carries the key, an expiry, and an HMAC over method, key, expiry, and, for uploads, the content type and size limit. An upload must send the content type it was signed for and no more bytes than allowed, and is refused once an object is stored under the key. Every download is an attachment in a sandbox, so a stored file never runs as a page on the app's origin. The path sits outside `/api`, so every API route still comes from the registry, and the API refuses a surface on a reserved path.

### Checks per shape (A)

`checks_ceiling` caps the setting of every Check in the deployment, as `require_sign_in_for_decisions` floors sign-in. The Organization setting `checks_ceiling` lowers it for one Organization, never above the profile's value, and is unset until an administrator sets it. A deployment the customer runs opts in: an unset Organization is at `off` there, and at the profile's value in dev and SaaS. Each change an Organization makes is recorded in its audit log as a settings change (`settings.changed`). A raise of what the deployment offers, the lower of the profile's ceiling and its adapter's, takes effect for an Organization as it is told: its ceiling in force counts the offer at the value it was last told of, and within a minute of the process starting with the new profile or adapter the worker records the new value, audits it as a settings change, and notifies each administrator (`org.manage`) whose Organization may now do more ([Assisted submission](assisted-submission.md), Privacy and data handling). The defaults are open question 11.

| Shape | `shape` | Typed-decision adapters allowed | `checks_ceiling` default | An unset Organization |
|---|---|---|---|---|
| Dev | `dev` | `fixture`, `endpoint`, `jev`, `claude`, `none` | `decide` | the profile's value |
| SaaS | `saas` | `jev` once its terms are in writing, `claude` once zero retention is arranged through sales, `none` | `require` | the profile's value |
| State and local | `state-local` | `endpoint` the customer authorized, `none` | `advise` | `off` |
| Federal civilian | `federal-civilian` | `endpoint` inside the boundary, `none` | `require` | `off` |
| IL5 | `il5` | `endpoint` inside the boundary, `none` | `off`, since no endpoint is authorized there | `off` |

A profile that selects an adapter its shape does not allow refuses to start.

`jev` and `claude` are never selected outside dev and SaaS: each is reached over the public internet. `jev` is selected in SaaS only once its terms are in writing and meet the zero-retention rule of the model row, and `claude` only once zero retention is arranged through sales. Each pins its host, model, and region, and the loader refuses to start it unless the allowed-service list names what it pins. `jev` reads the secret `jev-key` through the KMS port. `claude` uses workload identity federation where its entry names `federation`, on Google Cloud's metadata server in SaaS, and refuses to start without all five `ANTHROPIC_` settings; elsewhere it reads the secret `anthropic-key` through the KMS port. An `endpoint` adapter reads `MODEL_DECISIONS_URL` and the secret `model-decisions-key` through the KMS port, and behaves as [Assisted submission](assisted-submission.md), The endpoint adapter, says, at startup too; in dev it fronts a translator for development. A boundary profile calls the endpoint and nothing else, and the endpoint's host joins the allowed-service list with Phase 4's outbound-call assertion ([Security](security.md), Encryption and secrets). An adapter whose model reports no confidence caps every Check at `advise`. The `fixture` adapter answers from `dev/model-answers.json` (Assisted submission, The fixture adapter). The contract suite for typed decisions is in `packages/ports/src/testing`, and `pnpm adapter-contracts` checks every adapter runs it.

### Agents per shape (3)

`agents_ceiling` caps every Agent OfRecord runs in the deployment, as `checks_ceiling` caps every Check ([ADR 0013](adr/0013-people-and-agents-decide.md), section 12). The path to an Agent's approval starts with it, and the operator sets it (section 13). Its values follow the Agent modes, lowest first: `off`, where no Agent runs; `draft`, where Agents draft and act on nothing by themselves; `rules`, where an Organization permission rule may let a named Agent act on named operations; and `auto`, where an Organization may also set the mode in which an Agent acts by default inside its Envelope (section 9). The Organization setting `agents_ceiling` lowers it for one Organization, never above the profile's value, as `checks_ceiling` does: it is unset until an administrator sets it, and an unset Organization is at `off` in a deployment the customer runs and at the profile's value in dev and SaaS. A person's or a Project's layer may only lower an Agent's mode beneath that.

| Shape | `agents_ceiling` default | An unset Organization |
|---|---|---|
| Dev | `auto` | the profile's value |
| SaaS | `draft` | the profile's value |
| State and local | `off` | `off` |
| Federal civilian | `off` | `off` |
| IL5 | `off` | `off` |

A ceiling alone lets no Agent act by itself. An Agent still needs the Envelope of the Case's Process version and a permission rule, both allowing the act (ADR 0013, section 11), and acting on a judgement also takes two people holding `org.manage` and two of the customer's auditors who accepted Agent judgements on that Process (sections 12 and 13). A hosted Agent calls text completion through the adapter the profile selects and the allowed-service list holds (ADR 0009, section 2), so a profile with `model_text` `none` runs no Agent whatever its ceiling.

## Deployment kit (boundary shapes)

Signed image, SBOM, scan report, IaC module, an egress rule built from the allowed-service list and, for the services not yet on it, the Allowed services table, with its control statement, install and upgrade runbook with skipped-version migration evidence, NIST 800-53 High application-layer control statements, VPAT, offline entitlement file.
