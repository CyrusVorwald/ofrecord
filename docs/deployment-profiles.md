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

## Ports and adapters

| Port | Dev | SaaS | State and local | Federal civilian | IL5 |
|---|---|---|---|---|---|
| Identity (Members) | OIDC (Keycloak) | WorkOS (SAML termination, SCIM) | Entra ID or Okta via OIDC broker | agency IdP via OIDC (PIV/CAC behind it) | component IdP (CAC) |
| Identity (External Participants) | magic links | magic links | magic links | agency-approved magic links or agency IdP | rarely enabled |
| Email out | Mailpit | Amazon SES | customer M365 via Graph, or system domain | agency M365 via Graph | agency relay |
| Email in | Mailpit | system mailboxes | Graph-subscribed mailboxes | agency mailboxes | agency mail |
| Storage | local | GCS | GCS, CMEK | in-boundary GCS, CMEK | IL5 storage |
| KMS | local key | Cloud KMS | Cloud KMS, customer-managed | agency KMS | component KMS |
| Document sources | local folder | Graph, Drive, Box | Graph (customer tenant) | Graph (agency tenant) | Graph (component tenant) |
| Document processing | local | local, Extend later | local | local | local |
| PDF renderer | Chromium headless shell | Chromium headless shell | Chromium headless shell | Chromium headless shell | Chromium headless shell |
| Model: text (wave 6) | `fixture`, or `claude` with a key | `claude` through Vertex AI in the US, or Anthropic directly, once zero retention is signed (question 34); none until then | `claude` through Vertex or none | agency-authorized endpoint or none | component endpoint or none |
| Transcription (wave 6, ADR 0018) | `fixture`, `device`, or `google-stt` in a developer project | `google-stt` (Speech-to-Text in the US, data logging off) once its terms are signed (question 34); `device` selectable and forceable by the Organization | `device`; `google-stt` in the customer's project or the customer's `endpoint` if they approve | `device`; the agency's `endpoint`; `google-stt` only once the agency's authorization lists it | `device`; the component's `endpoint` |
| Context connectors (wave 6, ADR 0014 section 7) | `fixture`: pretend Teams, Outlook, and Slack links | Microsoft Graph (Outlook mail, Teams messages), commercial or GCC; Slack | Graph in the customer's cloud, asked outbound | Graph in GCC High, asked outbound | Graph in DoD, asked outbound |
| Meeting platforms (wave 6, ADR 0018) | a local fake Teams transcript | Microsoft Graph, commercial or GCC: transcripts by notification, calendars by a person's choice | Graph in the customer's cloud, asked outbound after the meeting | Graph in GCC High, asked outbound after the meeting | Graph in DoD, asked outbound after the meeting |
| Model: typed decisions (A) | fixture, an endpoint, `jev` or `claude` with a key | `claude` (Claude Haiku 5.5, Anthropic, `us`) once zero retention is arranged through sales, `jev` once its terms are in writing, or none | customer-authorized endpoint or none | agency-authorized endpoint or none | component endpoint or none |
| Audit filings (Phase 2) | file | FAC `api.fac.gov`, or file | file | file | file |
| Chat: Teams (ADR 0014) | `teams` on the local fake Teams | `teams`, commercial or GCC | `teams`: the tab, or the bot with `inbound_authorized` | `teams` in GCC High: the tab, or the bot with `inbound_authorized` | `teams` in DoD: the tab, or the bot with `inbound_authorized` |
| Chat: Slack (ADR 0014, wave 5) | `slack` on the local fake Slack | `slack` on `slack.com` (one Marketplace app), or `slack-gov.com` | none by default; `slack` only under a partner agreement, with `inbound_authorized` | none by default; `slack` on `slack-gov.com` only under a partner agreement, with `inbound_authorized` | none: GovSlack is authorized to Impact Level 4 |
| Logs | stdout | Cloud Logging via OTel | customer sink | agency SIEM via OTel | component SIEM |
| Timestamps (wave 5) | none | `rfc3161` at an AATL-listed authority (DigiCert `http://timestamp.digicert.com`) | `rfc3161` at the customer's choice, or none | `rfc3161` at the agency's authority, or none | `rfc3161` at the component's authority, or none |

Every AI feature reports "unavailable in this deployment" when no model adapter is selected. The transcription port (wave 6, ADR 0009, section 4) is a port of its own: with none selected, capture is unavailable and uploaded and platform transcripts still work. A boundary is told of no transcript, since it takes nothing inbound: it asks Graph for a meeting's transcripts after the meeting ends. The model port is one port with two methods, each served by the adapter the profile selects for it: text completion (wave 6) and typed decisions (A), which answer the Checks of [Assisted submission](assisted-submission.md). With no typed-decision adapter, Checks are unavailable and the product works on its deterministic rules. The application consumes OIDC only: one relying-party adapter (`packages/adapters/oidc`, on `oauth4webapi`) serves every profile, and Keycloak is the provider behind it in development. The remaining development adapters (`packages/adapters/local`) are Mailpit over its HTTP API, files on the local disk, one AES-256-GCM key on the local disk with secrets from the environment, a folder on the local disk as the document source, a JSON file of audit filings in the port's own shape keyed by UEI, and text extraction on the local machine (text formats as they are, PDF through pdfjs-dist in a worker thread with memory, time, byte, and page limits). The PDF renderer (`packages/adapters/chromium`, on `playwright-core`) prints the Audit package's HTML in Chromium's headless shell, in the worker, for every profile: the browser starts on the first render, runs one render at a time in a fresh context with JavaScript off, offline, and every request aborted, and is started with flags that turn off background traffic, extensions, and updates. The worker image carries the headless shell (`playwright-core install --with-deps chromium-headless-shell`) and sets `CHROMIUM_PATH`; a deployment without it still starts, and its packages with a PDF fail with a plain reason while JSON and CSV packages generate.

The PDF renderer runs in a worker image on a slim glibc base with fontconfig and the Liberation and DejaVu fonts, which is not distroless; the API image stays distroless (ADR 0004). Chromium opens no network connection: every request is refused, and a proxy to a closed port catches any that slip past, so its TLS module is never used and the FIPS posture rests on the API image and the database driver. The choice of image base is Phase 4 packaging. The local text extraction serves every profile in Phase 1; Extend's parse API is the planned SaaS adapter (Phase 2), offered with a VPC option but no FedRAMP path, so it is never selected in a boundary profile. Magic links, inbound mail, and logs select no adapter in Phase 1: magic links are built in the service, inbound mail is Phase 2, and logs go to stdout.

Ports are written to the core's needs, not to a provider: identity begins and completes a sign-in and returns the validated issuer and subject; email sends one message; storage stores, reads, and deletes an object and signs upload and download URLs, whose uploads it takes once, of their content type and size, until they expire; keys encrypt and decrypt with a bound context and hand out secrets; a document source lists items, reports an item's current version, and fetches one exact version; the model port's typed decisions (A) take a state and typed questions and answer one typed answer per question with a probability or value, a confidence, the model's name and version, and usage, or answer unsupported; document processing extracts a file's text or answers unsupported; the PDF renderer prints one self-contained HTML document to a PDF of a given page size, with a header and footer on every page, and fetches nothing; audit filings answer a UEI's single audits with a fiscal year end on or after a day, newest first, one per fiscal year end, and an empty list for a UEI the registry does not know. Bodies travel as web streams, so a File never sits in memory twice, and every adapter that judges expiry takes the clock, so signed-URL tests are deterministic. Storage, keys, document sources, document processing, the PDF renderer, typed decisions (A), and audit filings have contract suites in `packages/ports/src/testing` that every adapter runs, checked by `pnpm adapter-contracts`. Identity is proven against a fake provider in the adapter's tests and against Keycloak; email against Mailpit. The clock is a port for testability and lives in the loader (Clock, below).

## Allowed services

| Class | SaaS | Federal civilian | IL5 |
|---|---|---|---|
| Compute | Cloud Run or GKE | GKE or Cloud Run in Assured Workloads | GKE in IL5 boundary |
| Database | Cloud SQL for Postgres, optional read replica | Cloud SQL for Postgres | Cloud SQL for Postgres |
| Object storage, keys, secrets | GCS, Cloud KMS, Secret Manager | same, CMEK | same, CMEK |
| Model | Anthropic `api.anthropic.com`, `claude-haiku-5-5`, `us`; TypeSafe `api.typesafe.ai`, `jev-1.13.0`, `us`; Vertex AI in the US for text (wave 6), its host and model pinned when the terms are signed | Vertex in boundary, if authorized; an authorized endpoint in boundary for typed decisions (A) | same |
| Speech (wave 6) | Google Speech-to-Text in the US, `us-speech.googleapis.com`, `chirp_3`, `us`, once the terms are signed (question 34), and the metadata server's token | the agency's authorized speech endpoint, if any | the component's, if any |
| Meeting platforms (wave 6) | Microsoft Graph and its sign-in host for the commercial and GCC clouds, already listed for Teams; for calendars also Google's `accounts.google.com`, `oauth2.googleapis.com`, and `www.googleapis.com` | Graph for GCC High | Graph for DoD |
| Public registries (Phase 2) | FAC `api.fac.gov` | none | none |
| Identity | WorkOS | none external | none external |
| Email | Amazon SES, `email.<region>.amazonaws.com`, SNS's certificates and subscriptions, `sns.<region>.amazonaws.com`, and the role's credentials from the link-local container or instance endpoint (`169.254.170.2`, `169.254.169.254`) | agency M365 | agency mail |
| Observability | Cloud Logging, Cloud Trace | OTel to agency sink | OTel to component sink |
| Timestamp authority (wave 5) | the one RFC 3161 address the profile lists, DigiCert's at launch | the agency's authority, if it names one | the component's, if it names one |
| MCP client metadata documents (wave 5) | the https address a client names as its id, read once when an administrator allows it | none | none |
| Webhook and callback destinations (wave 5) | any public host over https, never a private or reserved address | the hosts `allowed_services.webhooks` lists | same |

Adding a service to any column is a recorded decision.

The profile's allowed-service list is the one source of truth for where the API may call (ADR 0009). It holds the typed-decision providers `jev` and `claude` and the registry `fac` (ADR 0010); a boundary's `endpoint` host joins it with Phase 4's outbound-call assertion, and the other services the API calls, identity, email, and the metadata server, are governed by the table above until then. The loader refuses to start an adapter whose host, pinned model, or region the profile does not list. The network refuses every other destination: in SaaS, egress rules built from the list and the table; in a boundary, the boundary's own controls.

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
    "logs": "otel",
    "chat": []
  },
  "allowed_services": { "model_decisions": [] },
  "defaults": {
    "require_sign_in_for_decisions": true,
    "mcp_tier4_enabled": false
  }
}
```

Adapter names, per port: identity `oidc`, `workos`; identity_external `magic-link`, `none`; email_out `mailpit`, `ses`, `graph`, `smtp`; email_in `mailpit`, `graph`, `none`; storage `local`, `gcs`; kms `local`, `cloud-kms`; document_sources `local`, `graph`, `drive`, `box`; document_processing `local`, `extend`; pdf_renderer `chromium`; model_text `none`, `fixture`, `claude`, `endpoint` (wave 6: `fixture` in dev only, `claude` in dev and SaaS, `endpoint` in every shape, and the boundary shapes `endpoint` or `none`; `allowed_services.model_text` lists where `claude` may call, as `model_decisions` does, and in dev a `claude` selection with no `anthropic-key` serves the committed replies in `dev/assistant-replies.json` and says so once at startup); logs `stdout`, `otel`. The assisted submission slice (A) adds `adapters.model_decisions`, required, with the names `none`, `fixture`, `jev`, `claude`, and `endpoint`, and three optional defaults: `checks_ceiling` (`off`, `advise`, `require`, or `decide`; the shape's when left out, and allowed above it), `checks_timeout_ms` (100 to 30000; 2000 when left out), and `checks_sample_rate` (0 to 1; 0.1 when left out). The public records plan (Phase 2) adds `adapters.audit_filings`, `none` when left out, with the names `none`, `file`, and `fac`, and `allowed_services.audit_filings`, each entry `{ adapter, host }` matched on host, with the key `fac-key` through the KMS port. Approving from Teams and Slack (ADR 0014) adds `adapters.chat`, a list of the platforms cards are drawn on, empty when left out, with the names `teams` and `slack`, each at most once, since a deployment serves Organizations on either; and `chat`, `{ teams: { cloud, inbound_authorized, surface }, slack: { host, inbound_authorized } }`, each block required with its platform and refused without it (Teams and Slack, below). A name the file may use but the build does not include refuses to start. `allowed_services.model_decisions` lists where `jev` and `claude` may call, each entry `{ adapter, host, model, region }`: the adapter, its provider's host name with no scheme, port, or path, the pinned model, and the region (`us` for now); a `claude` entry also requires `credentials`, `federation` or `key`. A profile that selects `jev` or `claude` without an entry for it refuses to start, and so does one that lists an adapter it does not select or its shape does not allow. Phase 1 ships the loader and the `dev` profile; other profiles arrive with their adapters (roadmap; Phase 4 for the boundary shapes). Unselected adapters are excluded from the image at build time (Phase 4). Meetings (wave 6) add `adapters.transcription`, `none` when left out, with the names `none`, `fixture`, `device`, `google-stt`, and `endpoint`, each shape allowing those [Ports and adapters](#ports-and-adapters) gives it, and `allowed_services.transcription`, at most one entry: `{ adapter: "google-stt", host, model, region }` or `{ adapter: "endpoint", host }`. A profile that selects `google-stt` or `endpoint` without its entry, or lists one it does not select, refuses to start. Context (wave 6, slice K1; [ADR 0014](adr/0014-integrations-and-the-extension-platform.md), section 7) adds `adapters.context_sources`, a list, empty when left out, with the name `fixture` alone for now: the dev profile's pretend Teams, Outlook, and Slack, answering links at the reserved host `context.ofrecord.test` from `dev/context-items.json` and calling nothing, refused in every shape but `dev`. Outlook mail and Teams messages through Graph (slice K2) join it, each with its `allowed_services` entry as the model's are. Slice C adds `adapters.meeting_platforms` and `adapters.calendars`, and `meeting_platforms.teams.cloud` ([Teams transcripts and calendars](#teams-transcripts-and-calendars-wave-6-slice-c)).

### Defaults per shape

A profile file sets `require_sign_in_for_decisions` and `mcp_tier4_enabled` (2) itself, the dev profile false and true; the shape fills only `identity_external` (below) and the Checks defaults (Checks per shape). Each is the default of an Organization setting. Sign-in to decide from an emailed link is a floor a Requirement may raise and never lower (`requireSignIn`), and an emailed page renders on a GET and records a Decision only on a POST ([Security](security.md)). `require_sign_in_for_decisions` binds Members. An External Participant acts from a link where `identity_external` is `magic-link`; `none` refuses invitations, asks no participant, so a Party's Requirement waits on no one until its escalation asks, answers existing links as no longer working, and drops their notices (2). `identity_external` may be left out of a profile file, which takes its shape's: `magic-link` for dev, SaaS, and state and local, `none` for federal civilian and IL5, where an approving agency sets `magic-link` itself. Deciding a review or approval over MCP follows the conditions in [API and MCP surface](api-surface.md), MCP. `retention_years` counts from the day a Case ends; none keeps everything until an administrator sets a period, and the product imposes no floor ([Security](security.md), Retention). No profile file carries `retention_years` yet: the field joins the file with the purge that reads it (roadmap Phase 3), and until then every deployment keeps everything, the dev default. A rate limit switch and a call-home switch join the defaults the same way, with what reads them.

### Environment

Defaults apply to the `dev` profile only. Every other profile must set each variable below; only `OFRECORD_ORGANIZATION` (unless single-tree), `DATABASE_POOL_MAX` (10 when unset), `OFRECORD_DEV_CLOCK_SHIFT` (the dev profile's alone, refused in any other), `CHROMIUM_PATH`, `MODEL_DECISIONS_URL` (unless `model_decisions` is `endpoint`), `OFRECORD_SECRET_JEV_KEY` (unless it is `jev`), `OFRECORD_SECRET_ANTHROPIC_KEY` (unless it is `claude` and the entry names `key`), `OFRECORD_AUDIT_FILINGS_FILE` (unless `audit_filings` is `file`), the `ANTHROPIC_` settings (unless the `claude` entry names `federation`), and `PORT`, `NODE_ENV`, and `WEB_DIST`, which the server's start reads with the same defaults in every profile, may be left unset. An `http:` issuer is accepted in `dev` only; any other profile refuses to start on one. Relative directories resolve from the repository root. `pnpm dev` reads `.env` at the repository root. The database login role must be a member of `ofrecord_app`: the service sets that role at the start of every transaction.

| Variable | Default (dev profile) | Read by |
|---|---|---|
| `OFRECORD_PROFILE` | `dev` | the loader |
| `DATABASE_URL` | the compose Postgres | the service, the worker, and the event stream's listener |
| `DATABASE_POOL_MAX` | 10 | the most database sessions the process holds (Database pool, below) |
| `OFRECORD_DEV_CLOCK_SHIFT` | unset; `6h`, `-2d`, `90m` | the dev profile's clock, shifted from the start (Clock, below); refused in any other profile |
| `OFRECORD_PUBLIC_URL` | `http://localhost:3000` | signed storage URLs, the sign-in callback, emailed links, the origin form posts must come from |
| `OFRECORD_ORGANIZATION` | `example` | the Organization a sign-in uses when the request names none; required for a single tree |
| `OFRECORD_DATA_DIR` | `.data` | local storage objects, the local key, and the local signing keys under `signing-keys/` (wave 5; [Security](security.md), Signing keys) |
| `OFRECORD_DOCUMENTS_DIR` | `dev/documents` | the local folder document source |
| `OFRECORD_AUDIT_FILINGS_FILE` | `dev/audit-filings.json`, the sample's UEIs with no filings; `pnpm dev:demo` writes `.data/audit-filings.json`, which a server started for the demo names here; required when `audit_filings` is `file`, and refused at startup when no file is there | the `file` adapter for audit filings, read on each lookup |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID` | the dev Keycloak realm, `ofrecord-web` | the OIDC adapter |
| `OFRECORD_SECRET_<NAME>` | dev defaults for `oidc-client-secret` and `storage-signing` | secrets through the KMS port |
| `MAILPIT_URL`, `EMAIL_FROM` | `http://localhost:8025`, `OfRecord <no-reply@ofrecord.local>` | the Mailpit adapter; `EMAIL_FROM` is the SES adapter's sender too |
| `SES_REGION`, `SES_TOPIC_ARN`, `SES_CONFIGURATION_SET`, `OFRECORD_SECRET_SES_CREDENTIALS` (wave 4) | unset; the region and topic are required when `email_out` is `ses`, and the credentials: the container's or instance's role when the secret `ses-credentials` is unset (the ECS task role or EKS Pod Identity through `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` or `AWS_CONTAINER_CREDENTIALS_FULL_URI`, else the instance profile through IMDSv2), read at startup and again five minutes before each set ends, as AWS advises; otherwise the secret's long-lived key, `accessKeyId:secretAccessKey`. Temporary credentials in the secret are refused at startup, since they end within hours and nothing could read them again | the `ses` adapter: where it sends, the SNS topic its bounce, complaint, and reject events arrive by (no other is taken), and the configuration set that publishes them |
| `SES_URL` (wave 4) | unset: SES's own API in the region | the `ses` adapter's API, for a test; https outside `dev` |
| `SPEECH_ENDPOINT_URL` (wave 6) | unset; required when `transcription` is `endpoint`, `wss:` outside `dev`, its host listed | the `endpoint` transcription adapter, with the secret `speech-endpoint-key` |
| `GOOGLE_STT_PROJECT` (wave 6) | unset; required when `transcription` is `google-stt` | the project Speech-to-Text runs in; the token is the metadata server's, or in `dev` the secret `google-stt-token` when set |
| `MODEL_DECISIONS_URL` (A) | unset; required when `model_decisions` is `endpoint`, and https outside `dev` | the `endpoint` adapter, with the secret `model-decisions-key` |
| `OFRECORD_SECRET_JEV_KEY` (A) | unset | the `jev` adapter, as the secret `jev-key` |
| `OFRECORD_SECRET_ANTHROPIC_KEY` (A) | unset | the `claude` adapter, as the secret `anthropic-key`, when its entry names `key` |
| `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`, `ANTHROPIC_WORKSPACE_ID`, `ANTHROPIC_IDENTITY_AUDIENCE` (A) | unset; required when the `claude` entry names `federation`; `ANTHROPIC_WORKSPACE_ID` alone is read with `key` too, for a key scoped to a person | the `claude` adapter's token exchange, and the workspace a key names |
| `TEAMS_APP_ID`, `TEAMS_TENANT_ID` | unset; the local fake Teams needs neither | the `teams` adapter: the app's Entra application id, the audience of every inbound token and of the tab's single sign-on, and the tenant it is registered in, whose Graph token the tab's notices use and whose sign-ins the tab takes; its secret is `OFRECORD_SECRET_TEAMS_APP_SECRET` (`teams-app-secret`) |
| `SLACK_APP_ID`, `SLACK_CLIENT_ID` (wave 5) | unset; the local fake Slack needs neither | the `slack` adapter: the app's id, which every payload must name, and its OAuth client id; its secrets are `OFRECORD_SECRET_SLACK_CLIENT_SECRET` (`slack-client-secret`) and `OFRECORD_SECRET_SLACK_SIGNING_SECRET` (`slack-signing-secret`), each with a dev default for the fake |
| `GOOGLE_CALENDAR_CLIENT_ID` (wave 6) | unset; the dev profile uses the local fake Google | the `google` calendar: the OAuth client people connect their Google calendar through, read only; its secret is `OFRECORD_SECRET_GOOGLE_CALENDAR_CLIENT_SECRET` (`google-calendar-client-secret`), with a dev default for the fake |
| `PORT` | `API_PORT`, the checkout's slot in `.env`, else 3001 | the HTTP listener, as a host or CI sets it |
| `NODE_ENV` | unset; `production` serves the built web app in the same process | the server's start |
| `WEB_DIST` | unset: `apps/web/dist` | where `NODE_ENV=production` serves the built web app from |
| `CHROMIUM_PATH` | unset: the headless shell `playwright-core install` placed in its cache (playwright-core never downloads a browser itself) | the Chromium PDF renderer; points at the image's headless shell |

### Teams (ADR 0014)

`adapters.chat` is `none` (the default) or `teams`; with `teams`, `chat` names the cloud: `commercial`, `gcc`, `gcc-high`, `dod`, or `local`, the dev profile's alone. Each cloud is Microsoft's hosts, taken from the Teams SDK's own presets:

| Cloud | Bot token from | Inbound tokens (keys, issuer) | Conversations opened at |
|---|---|---|---|
| `commercial` | `login.microsoftonline.com` | `login.botframework.com`, `https://api.botframework.com` | `smba.trafficmanager.net` |
| `gcc` | `login.microsoftonline.com` | as commercial | `smba.infra.gcc.teams.microsoft.com` |
| `gcc-high` | `login.microsoftonline.us` | `login.botframework.azure.us`, `https://api.botframework.us` | `smba.infra.gov.teams.microsoft.us` |
| `dod` | `login.microsoftonline.us` | as GCC High | `smba.infra.dod.teams.microsoft.us` |

Replies go to the `serviceUrl` a verified activity named, which is a host of the same cloud. Each of these hosts joins the egress rule when a profile selects that cloud, a recorded decision.

**Teams posts every press to the bot over the public internet, and Microsoft offers no private path.** So a deployment the customer runs (`state-local`, `federal-civilian`, `il5`) draws Approve buttons in Teams only with `"inbound_authorized": true`, the agency's recorded decision to open that one path (`/chat/teams/messages`, verified by token, ideally limited to Microsoft's `AzureBotService` address ranges) with the bot registered in its own Azure Government subscription for GCC High and DoD. Without it, **a boundary has no Approve button in Teams**: its Teams is the tab (`chat.teams.surface`, `tab` there unless the file says `bot`, which it may only with `inbound_authorized`; `bot` elsewhere, and `tab` may be chosen in any shape). The tab is a Teams app with no bot: two personal tabs, My work and Inbox, that load OfRecord's own `/teams` page in the person's Teams client inside the agency's network, signed in by Teams single sign-on, and activity feed notifications sent outbound through Microsoft Graph (`sendActivityNotification`, app-only, with the Entra application's `TeamsActivity.Send` permission) to `graph.microsoft.com`, `graph.microsoft.us`, or `dod-graph.microsoft.us`, each opening the tab at the Assignment's page. Nothing comes in from Teams. The decision is made on OfRecord's own page; Notifications settings say "Teams cannot reach this deployment, so approvals open in OfRecord inside Teams." The tab works beside the bot too, wherever Teams is selected.

**The tab's sign-in.** The `/teams` page loads Microsoft's Teams SDK (`@microsoft/teams-js`, in that page's chunk alone) and asks it for a single sign-on token for the app's application ID URI, `api://<public host>/<TEAMS_APP_ID>`; `POST /auth/teams` verifies it against the tenant's keys (`<login host>/<TEAMS_TENANT_ID>/discovery/v2.0/keys`: RS256, issuer the tenant's version 2, audience the app, its lifetime with five minutes' skew) and signs in the Member whose sign-in through that same tenant recorded the same tenant and object id. A person who has never signed in to OfRecord through the tenant is told to sign in once in the browser. The session cookie it sets is `SameSite=None; Secure; Partitioned`, so a browser keeps it for Teams' frame alone. Only `/teams` may be framed, and only by the cloud's Teams clients (`frame-ancestors`); every other page is framed by no one, so the tab moves to My work, the Inbox, or a case inside the page, never by loading another address.

**The Teams app package.** `GET /chat/teams/app.zip` answers the package an administrator uploads in the Teams admin center (in GCC High and DoD, a custom app is the only kind): a manifest (schema 1.19) with the two tabs, `webApplicationInfo` naming the app and its application ID URI, the public host as its one valid domain, and the bot where the profile draws cards; and two icons. An app setup policy pins it for the people who approve, and installs it for them, which Graph needs before it can notify them.

`local` is a fake Teams the dev profile serves at `/fake-teams` (`packages/adapters/teams/src/fake.ts`): Microsoft's OpenID metadata and a signing key, the bot's token endpoint, and the Bot Connector's conversations and messages, which it records (`GET /fake-teams/conversations`); `POST /fake-teams/deliver` signs an install or a press as Microsoft would and posts it to the bot. For the tab it also serves Entra's keys for a tenant, Graph's `sendActivityNotification`, which it records (`GET /fake-teams/notifications`), and `POST /fake-teams/sso`, which issues a single sign-on token for a person as Entra does; the dev profile's tenant is `00000000-0000-4000-8000-0000000000bb`. The real adapter verifies it as it verifies Microsoft, so `pnpm dev` and the browser tests run the whole loop with no tenant.

**A live test in a tenant (owner steps).**
1. Get a Microsoft 365 developer tenant (Microsoft 365 Developer Program, or a Teams-enabled test tenant) where you can upload custom apps.
2. In the Azure portal (`portal.azure.com`; `portal.azure.us` for GCC High or DoD), create a single-tenant Entra app registration and a client secret, then an Azure Bot resource using that app id, with the Microsoft Teams channel enabled and the messaging endpoint `https://<public host>/chat/teams/messages` (a tunnel such as `devtunnel` or `ngrok` to the slot's API works for a trial).
3. Run the API with a profile selecting `teams` on `commercial` (or `gcc`), `TEAMS_APP_ID`, `TEAMS_TENANT_ID`, `OFRECORD_SECRET_TEAMS_APP_SECRET`, and `OFRECORD_PUBLIC_URL` the public host.
4. Make a Teams app package: a manifest (schema 1.17 or later) with a bot whose id is the app id, scope `personal`, `validDomains` naming the public host, and two icons; zip it and upload it as a custom app (Teams, Apps, Manage your apps, Upload an app), or through the Teams admin center.
5. Add the app for yourself: its welcome card offers Connect; open it, sign in to OfRecord, and enter the code the bot then sends you in Teams, or sign in to OfRecord through the same Entra tenant so the account is matched without connecting. The bot hears only people of `TEAMS_TENANT_ID`.
6. Start a case whose Approval waits on that Member; approve from the card, and check: "Recording your decision…" with no button, then "You chose Approve on …"; the history reads "… in Teams."; a second person's copy of a pool's card is rewritten; a refresh after a change on the web.
7. Verify what the fixtures could not: proactive messages to an Entra object id, `refresh` in each client (desktop, web, phone), markdown escaping in names, and, in a GCC High tenant, the same steps in Azure Government.

**The tab in a tenant (owner steps).**
1. In the same Entra app registration, add a client secret if none, expose an API with the application ID URI `api://<public host>/<app id>` and the scope `access_as_user` (the tab's sign-in refuses a token without it), set the manifest's `accessTokenAcceptedVersion` to 2 (version 1 tokens are refused), and pre-authorize Teams' clients (`1fec8e78-bce4-4aaf-ab1b-5451cc387264` and `5e3ce6c0-2b1f-4285-8d4b-75ee78787346`); grant the application permission `TeamsActivity.Send` with administrator consent.
2. Run the API with a profile selecting `teams` with `"surface": "tab"` (or a boundary shape without `inbound_authorized`), and download `https://<public host>/chat/teams/app.zip`.
3. Upload it in the Teams admin center and pin it with an app setup policy for the people who approve, which also installs it for them.
4. Sign in to OfRecord once in the browser through the tenant, then open the OfRecord app in Teams: My work opens signed in. Start a case that waits on you and check the activity feed entry, and that it opens the tab at the case.
5. Verify what the fakes could not: the single sign-on token's issuer and audience in each client, the partitioned cookie in Teams on the web and on the desktop, the deep link's format in GCC High (`gov.teams.microsoft.us`) and DoD, and Graph's answer when the app is not installed for a person.

### Teams transcripts and calendars (wave 6, slice C)

`adapters.meeting_platforms` lists the platforms whose transcripts a Meeting may take after it ends (`teams` now; empty when left out), and `adapters.calendars` the calendars a person may connect, read only (`microsoft`, `google`; empty when left out). `meeting_platforms.teams.cloud` names Teams' cloud as `chat.teams.cloud` does, and falls back to it when left out; a profile that selects Teams meetings or Outlook calendars with neither refuses to start, `local` is the dev profile's alone, and Google calendars are refused in every boundary shape, since `www.googleapis.com` is a public service a boundary does not call.

**One app registration per cloud family.** Transcripts and Outlook calendars use the Teams app's own Entra registration (`TEAMS_APP_ID`, `TEAMS_TENANT_ID`, `teams-app-secret`): the commercial cloud and GCC share Microsoft's commercial Graph (`graph.microsoft.com`) and sign-in host (`login.microsoftonline.com`), so one registration serves both; GCC High and DoD need their own registration in Azure Government, on `login.microsoftonline.us` and `graph.microsoft.us` or `dod-graph.microsoft.us`. Copilot's meeting insights exist only in the commercial cloud and GCC, so there a Meeting may also carry "Written by Microsoft 365 Copilot. Not reviewed in OfRecord.", and in GCC High and DoD never. In SaaS the app is multi-tenant: each customer's administrator grants it in their own tenant and records that tenant in Settings, Meetings (`teams_tenant_id`); a deployment the customer runs reads its own `TEAMS_TENANT_ID`. Only a meeting whose join link names the Organization's tenant may be linked, so one customer cannot read another's meeting through the shared app.

**Told, or asking.** Where the shape takes inbound calls (dev and SaaS, `platform_notifications`), linking a meeting subscribes, as the System, to `communications/onlineMeetings/{id}/transcripts` with `changeType: created`, a random `clientState` whose SHA-256 alone is stored, the notification address `/platforms/teams/notifications/<organization>` and the lifecycle address `/platforms/teams/lifecycle/<organization>`, for 4,260 minutes (Graph allows 4,320), and renews it a day before it lapses while the meeting waits; a notification is believed only for its subscription and secret, and makes the System ask Graph, never takes the post's word. Whatever the shape, the System asks Graph itself five minutes after the meeting ends and every quarter hour after, for a day, then records that Teams made no transcript. A boundary takes nothing inbound, so it only asks (ADR 0005). Each answer is recorded on the Meeting (`platform_state`) and in the audit log: fetched, blocked by the tenant's policy ("Your organization's Teams policy blocks transcripts."), or not made ("Teams did not make a transcript of this meeting.").

**Calendars.** A person connects their own calendar from Settings, Calendar: Outlook through Entra's `organizations` authority with `openid email offline_access Calendars.Read`, Google with `openid email calendar.events.readonly` and offline access, each by the authorization code flow with PKCE, the provider sending the browser back to `/calendar/connected`. OfRecord keeps the refresh token sealed through the KMS port and reads the next 14 days of events only when a Case asks, keeping none. `calendar_reading` lets people do it: on in dev and SaaS, off in every boundary shape until an administrator turns it on. `GOOGLE_CALENDAR_CLIENT_ID` and the secret `google-calendar-client-secret` name Google's OAuth client.

`local` serves Graph's meetings, transcripts, Copilot's insights, subscriptions, and calendar view from recorded responses (`packages/adapters/teams/src/recorded-graph/`, `fake-graph.ts`) under `/fake-teams/graph`, signs a work account in under `/fake-teams/login/organizations`, and validates and posts notifications as Graph does; `POST /fake-teams/graph-control/transcribe {"meeting": "untranscribed"}` makes the recorded meeting's transcript and tells its subscribers. The dev tenant has a recorded meeting, "Risk review with Ferncliff", whose join link is in the recording. `/fake-google` serves Google's consent, token, and `events.list` from `packages/adapters/google-calendar/src/recorded/events.json`.

**Administrator runbook: Teams transcripts in a tenant.**
1. **Register the app** (Azure portal, `portal.azure.com`; `portal.azure.us` for GCC High and DoD): the Teams app's registration, multi-tenant for SaaS, with a client secret; redirect URI `https://<public host>/calendar/connected` (Web) for calendars.
2. **Permissions.** Application: `OnlineMeetings.Read.All` (find a meeting by its join link), `OnlineMeetingTranscript.Read.All` (list and read transcripts and subscribe to them), and in the commercial cloud and GCC `OnlineMeetingAiInsight.Read.All` (Copilot's insights; needs Copilot licences). Delegated, for calendars: `Calendars.Read`, `offline_access`, `openid`, `email`. Nothing that writes.
3. **Grant consent** in the customer's tenant as a Global or Privileged Role Administrator: `https://login.microsoftonline.com/<tenant id>/adminconsent?client_id=<app id>` (`login.microsoftonline.us` in Azure Government).
4. **Allow the app to read meetings** with an application access policy, without which an app-only token reads no one's meetings (Teams PowerShell):
   `New-CsApplicationAccessPolicy -Identity OfRecord-Meetings -AppIds "<app id>" -Description "OfRecord reads meetings linked to cases"`, then `Grant-CsApplicationAccessPolicy -PolicyName OfRecord-Meetings -Global` (or `-Identity <user>` per organizer, to limit it to the people whose meetings may be linked). It can take up to 30 minutes to apply.
5. **Turn on Graph access to transcripts**: Teams admin center, Meetings, Meeting policies, Recording and transcription, "Transcription" on for the organizers; and the tenant switch "Graph API access to transcripts" (Teams admin center, or `Set-CsTeamsMeetingConfiguration`). With it off, every transcript call and subscription answers 403 `GraphAccessToTranscriptsDisabled`, and OfRecord says "Your organization's Teams policy blocks transcripts."
6. **Speaker attribution.** With the tenant's speaker attribution off, Graph withholds speakers' names (403 `SpeakerAttributionNotAllowed`); OfRecord then takes the transcript without names, records `speakers_withheld`, and the transcript shows no speakers.
7. **Record the tenant in OfRecord** (SaaS): Settings, Meetings, "Microsoft tenant", the tenant id from the Entra admin center's Overview.
8. **Check it** with one meeting: link a Teams meeting you organized that had transcription on, wait until it ends, and look for "Transcript from Microsoft Teams" on the Meeting within half an hour. "Your organization's Microsoft tenant has not allowed OfRecord to read this meeting" means step 3 or 4 is missing; "blocked by policy" means step 5.

**A live tenant test (owner steps).** Not run: no tenant was signed in to and no meeting recorded in building this. To run once: a Microsoft 365 developer tenant with Teams Premium or E5 trial licences; steps 1 to 8 above against a tunnel to the slot's API (`devtunnel host -p 3091`); schedule a Teams meeting, turn on transcription, speak two lines from two accounts, end it, and check (a) the subscription's validation and notification arrive at `/platforms/teams/notifications/<organization>` with the secret, (b) `JoinWebUrl` matches the link as Outlook shows it, (c) the speakers map to the two Members, (d) Copilot's insights appear where licensed, (e) turning "Graph API access to transcripts" off makes the next meeting "blocked by policy", (f) an Outlook calendar connects and lists the meeting. In GCC High: the same in an Azure Government tenant, which also settles open question 40.

### Slack (ADR 0014, wave 5)

With `slack` in `adapters.chat`, `chat.slack.host` names where Slack is: `slack.com`, GovSlack's `slack-gov.com`, or `local`, the dev profile's alone. GovSlack has its own app console (`api.slack-gov.com/apps`), OAuth, Web API, and response URLs, so one app registration serves one host:

| Host | Add to Slack and Sign in with Slack | Web API | Press answers (`response_url`) |
|---|---|---|---|
| `slack.com` | `slack.com/oauth/v2/authorize`, `slack.com/openid/connect/authorize` | `slack.com/api/` | `hooks.slack.com` |
| `slack-gov.com` | `slack-gov.com/oauth/v2/authorize`, `slack-gov.com/openid/connect/authorize` | `slack-gov.com/api/` | `hooks.slack-gov.com` |

The adapter calls only these, through the shared bounded fetch; each joins the egress rule when a profile selects the host, a recorded decision. **Slack posts every press to the app's Interactivity URL over the public internet**, and Socket Mode, the outbound alternative, is not allowed in the Marketplace, so a deployment the customer runs may select `slack` only with `"inbound_authorized": true`, the agency's recorded decision to open `/chat/slack/actions` (verified by the signing secret); a federal boundary only on `slack-gov.com`, which is FedRAMP High; and an IL5 boundary not at all, since GovSlack is authorized to Defense Department Impact Level 4. Unlike Teams, Slack has no tab for a boundary Slack cannot reach: such an Organization approves by email and in OfRecord. **A boundary install is not offered Slack by default** (owner, 2026-10-14): SaaS ships one Slack Marketplace app, and Slack's API Terms let a vendor give a single customer its own app only under a partner agreement with Slack or Salesforce, which OfRecord pursues only when a single-tenant customer actually needs Slack; agencies mostly use Teams. The profile rules above say what such a deployment may select once that agreement exists.

Each Organization adds its own workspace: an administrator chooses Add to Slack in Organization settings, Slack asks the workspace's administrator to allow the app (bot scopes `chat:write` and `im:write`, nothing that reads messages), and the bot token is sealed through the KMS port. An Enterprise organization's org-wide install is one row, keyed by the organization's id. Each Member then connects their own account from Notifications settings with Sign in with Slack, or from the Connect button a press offers.

`local` is a fake Slack the dev profile serves at `/fake-slack` (`packages/adapters/slack/src/fake.ts`): one workspace, Kettle Basin (`T0FAKE0001`), with the dev sign-in's four people (`U0FAKEADMN`, `U0FAKEAPPR`, `U0FAKERVWR`, `U0FAKERQST`); the Add to Slack page with Allow, and the Sign in with Slack page with a Continue as button for each person; the OAuth exchanges (a bot token, and an ID token naming the person, the workspace, and the nonce); `conversations.open`, `chat.postMessage`, `chat.update`, and `auth.revoke`; and the response URLs it hands out. It records every message and every version of it (`GET /fake-slack/conversations`), and `POST /fake-slack/deliver` with `{ user, label }` presses the button labelled `label` on that person's latest card as it now stands, signed with the signing secret as Slack signs, so `pnpm dev` and the browser tests run the whole loop, from Add to Slack to the rewritten card, with no workspace. `POST /fake-slack/uninstall` ends every token, as removing the app in Slack does.

**A live test in a workspace (owner steps).**
1. Create a Slack app at `api.slack.com/apps` (GovSlack: `api.slack-gov.com/apps`) from scratch in a test workspace. Under OAuth and Permissions, add the redirect URLs `https://<public host>/chat/slack/installed` and `https://<public host>/chat/slack/connected`, and the bot scopes `chat:write` and `im:write`. Under Interactivity and Shortcuts, turn interactivity on with the Request URL `https://<public host>/chat/slack/actions`. Under App Home, turn on the Messages tab. Under OpenID Connect, nothing to set: Sign in with Slack uses the same client.
2. Run the API with a profile selecting `slack` on `slack.com`, `SLACK_APP_ID`, `SLACK_CLIENT_ID`, `OFRECORD_SECRET_SLACK_CLIENT_SECRET`, `OFRECORD_SECRET_SLACK_SIGNING_SECRET`, and `OFRECORD_PUBLIC_URL` the public host (a tunnel such as `ngrok` to the slot's API works for a trial).
3. As an OfRecord administrator, choose Add to Slack in Organization settings and allow it in the workspace; the workspace is listed.
4. As a Member, choose Connect Slack in Notifications settings and continue as yourself; the account is listed.
5. Start a case whose Approval waits on that Member; in Slack's direct message from the app, check the card: the summary in the phone notification, the conditions, the facts, the Evidence links, the confirmation sentence, Approve, and Open in OfRecord. Press Approve and check: "Recording your decision…" at once with no button, then "You chose Approve on …"; the history reads "… in Slack."; a second person's copy of a pool's card is rewritten; a decision on the web rewrites the card.
6. Verify what the fixtures could not: the screen reader's reading of a card (VoiceOver on desktop and phone), the button's spoken name, the 3-second answer under load, an Enterprise organization's org-wide install (the tenant is the organization, and Sign in with Slack names `https://slack.com/enterprise_id`), removing the app in Slack (the next card records the workspace lost), and the same steps on GovSlack.

### Email delivery reports (wave 4)

An email adapter may read its provider's delivery reports ([API and MCP surface](api-surface.md), Notices, Delivery failures). The `ses` adapter (owner, 2026-10-11: SES reports arrive signed, and SES runs in AWS GovCloud with FedRAMP High) sends through the SES v2 API (`POST /v2/email/outbound-emails`), signed with AWS Signature Version 4 on `node:crypto`, with the notice's reference as the message tag `ofrecord` and the configuration set when one is named. SES publishes Bounce, Complaint, and Reject events to an SNS topic subscribed over https to `https://<public URL>/hooks/email`. The adapter takes a message only after verifying its SNS signature: SignatureVersion 2 (SHA256withRSA) alone, the certificate fetched over https from `sns.<region>.amazonaws.com` alone, ending `.pem`, and in force, and the topic the deployment's `SES_TOPIC_ARN`; anything else answers 401. SNS discards a message answered with any 4xx but 429 and retries a 5xx, so a report OfRecord cannot judge yet answers 503, never a 4xx: the certificate could not be fetched or SNS answered an error for it (a failed fetch is not remembered), the pinned topic still signs with version 1, or the subscription could not be confirmed. A body up to 1 MB is read, since the envelope's escaping can take a 256 KB message past 256 KB. A signed `SubscriptionConfirmation` is confirmed by fetching its `SubscribeURL`, only on that same host. Bounces are read as AWS describes them ([SES notification contents](https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html), Bounce types). A permanent bounce is `bounced`, or `blocked` when SES never tried because the address is on a suppression list or failed validation (`Suppressed`, `OnAccountSuppressionList`, `OnTenantSuppressionList`, `UnsubscribedRecipient`, `EmailValidationSuppressed`). SES reports a soft bounce only once it has stopped retrying, so a transient bounce is a message not delivered: `bounced` for a full mailbox, `blocked` when the receiving server refused its content, an attachment, or its size (`ContentRejected`, `AttachmentRejected`, `MessageTooLarge`). An undetermined bounce is `bounced`. A transient `General` bounce is none, since it is as often an out-of-office reply as a failure. A complaint is `complained`, but a `not-spam` report (the mailbox provider saying the mail is not spam) is none, and a complaint SES files for an address on its suppression list (`complaintSubType`) was never sent, so `blocked`. A reject is `blocked`; a delivery and every other event are none. SES's `MessageRejected` at send is `blocked`. Each failure also says whether it is the address's for good (`permanent`, wave 5 fix phase), as SES's own suppression list judges it ([SES suppression list](https://docs.aws.amazon.com/ses/latest/dg/sending-email-suppression-list.html): hard bounces and complaints, never soft bounces): a permanent bounce, an address SES already suppresses, and a complaint are permanent; a transient bounce, an undetermined one, a reject, and `MessageRejected` refuse this message, not the address, so they are not. The `mailpit` adapter reads no reports; it refuses mail to any address at four reserved domains with their failure, never reaching Mailpit, so a person, a test, or the demo can watch a failure raised:

| Domain | Failure |
|---|---|
| `bounce.ofrecord.test` | bounced, permanent (a hard bounce) |
| `mailboxfull.ofrecord.test` | bounced, not permanent (a soft bounce: a full mailbox) |
| `blocked.ofrecord.test` | blocked, permanent |
| `complaint.ofrecord.test` | complained, permanent |

Setting up the SNS topic for the `ses` adapter. An SNS topic signs with version 1 until told otherwise, and the adapter takes version 2 alone, so set these on the topic before subscribing the endpoint:

1. The topic attribute `SignatureVersion` to `2` (`aws sns set-topic-attributes --topic-arn <arn> --attribute-name SignatureVersion --attribute-value 2`). Until it is set, every report answers 503 and the process log says why.
2. An HTTP delivery policy that retries for longer than SNS's default of 3 tries 20 seconds apart, so a restart or a database failover loses nothing, for example `{"http":{"defaultHealthyRetryPolicy":{"numRetries":50,"numNoDelayRetries":0,"minDelayTarget":1,"maxDelayTarget":60,"numMinDelayRetries":2,"numMaxDelayRetries":35,"backoffFunction":"exponential"},"disableSubscriptionOverrides":false,"defaultRequestPolicy":{"headerContentType":"application/json"}}}` as the topic's `DeliveryPolicy`.
3. A dead-letter queue: an SQS queue named in the subscription's `RedrivePolicy`, so a report SNS gives up on is kept for an operator to replay rather than lost.

Then subscribe `https://<public URL>/hooks/email` with protocol `https`; the adapter confirms the subscription itself.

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

### MCP per shape (wave 5)

`mcp_enabled` turns the hosted MCP endpoint and its sign-in on ([API and MCP surface](api-surface.md), MCP). A profile file may set it; left out, it is the shape's. Off, every MCP address answers not found, and `get-meta`'s `features.mcp` says false.

| Shape | `mcp_enabled` default | Client metadata documents |
|---|---|---|
| Dev | on | read |
| SaaS | on | read |
| State and local | off | none |
| Federal civilian | off | none |
| IL5 | off | none |

A boundary shape starts with MCP off because an MCP client is an outside model the profile does not govern (ADR 0013, section 1), and an agency turns it on through its change process. On, a boundary still makes no outbound call for it: a client names itself only by registering, never by a metadata document at its own address, which OfRecord would have to fetch; and tokens are OfRecord's own, so no identity service beyond the sign-in the profile already names joins the list. Deciding a review or approval over MCP follows `mcp_tier4_enabled`, off in boundary shapes, as the section above says. Even on, `features.mcp` reads true for a signed-in caller only once their Organization has allowed a client.

### Webhooks per shape (wave 5)

Where a webhook or a case callback may send ([ADR 0014](adr/0014-integrations-and-the-extension-platform.md), section 2; [Security](security.md), Apps, webhooks, and callbacks), checked when it is made and again inside each connection's name lookup:

| Shape | Destinations | Scheme | Private and reserved addresses |
|---|---|---|---|
| Dev | any | http or https | allowed, for local receivers |
| SaaS | any public host | https | refused |
| State and local | the hosts `allowed_services.webhooks` lists | https | allowed, since a listed host may be inside the agency's network |
| Federal civilian | the hosts `allowed_services.webhooks` lists | https | allowed |
| IL5 | the hosts `allowed_services.webhooks` lists | https | allowed |

Each entry of `allowed_services.webhooks` is `{ host, purpose }`: a host name with no scheme, port, or path, and why it is there, such as the agency's Power Automate environment. With none listed, a boundary sends no webhook. An App's manifest names its outbound hosts with a purpose; the profile's list, not the manifest, decides where OfRecord sends.

### Agents per shape (Phase 3)

`agents_ceiling` will cap every Agent OfRecord runs in the deployment, as `checks_ceiling` caps every Check ([ADR 0017](adr/0017-agents-decide-under-two-keys-and-a-judge.md), section 5). No profile file carries it yet: it joins the file with the hosted Agent, in Phase 3. Its values follow the Agent modes, lowest first ([DECISIONS.md](../DECISIONS.md), Values the ADRs rely on, ADR 0017): `off`, where no Agent runs; `draft`, where Agents draft and act on nothing by themselves; `rules`, where an Organization permission rule may let a named Agent act on named operations, never on a judgement; and `auto`, where a judge also reviews each act the rules leave open, and a judgement may act past it (ADR 0017, sections 3 and 4). The Organization setting lowers it for one Organization, never above the profile's value, as `checks_ceiling` does: unset until an administrator sets it, an unset Organization is at `off` in a deployment the customer runs and at the profile's value in dev and SaaS.

| Shape | `agents_ceiling` default | An unset Organization |
|---|---|---|
| Dev | `auto` | the profile's value |
| SaaS | `draft` | the profile's value |
| State and local | `off` | `off` |
| Federal civilian | `off` | `off` |
| IL5 | `off` | `off` |

A ceiling alone lets no Agent act by itself. An Agent still needs the Envelope of the Case's Process version and a permission rule, both allowing the act, and a judgement also needs `auto`, the judge's approval, two people holding `org.manage`, and the customer's auditors who accepted Agent judgements on that Process (ADR 0017, sections 2, 5, and 6). A hosted Agent and its judge call text completion through the adapter the profile selects and the allowed-service list holds ([ADR 0009](adr/0009-model-gateway.md), section 2), so a profile with `model_text` `none` runs no Agent whatever its ceiling.

### Database pool (wave 5 fix phase)

The server's pool (`@ofrecord/db` `createDb`, `serverPoolLimits`) holds at most `DATABASE_POOL_MAX` sessions, 10 by default, and sets on each: `lock_timeout` 5 s, `statement_timeout` 30 s, and `idle_in_transaction_session_timeout` 5 minutes, and a request waits at most 10 s for a free client. pg's defaults wait for ever, so wave 5 quality found one row held `FOR UPDATE` for 40 s stalled every request in the process while `/healthz` stayed green (X-S3). A wait cut short (Postgres's `55P03`, `57014`, or `25P03`, or no client in time) answers 503 `unavailable`, "OfRecord is busy. Try again in a moment.", with `Retry-After: 1`; the web app's writes already try a 5xx once more with the same idempotency key; a command is never half-applied, since its transaction rolls back. Migrations set none of the limits. `/healthz` is liveness, the process answering, and touches nothing else, since the web app's online probe asks it; `/readyz` is readiness, for a load balancer: it runs `SELECT 1` through the process's own pool within 2 s and answers 200 `{ ready, database, database_ms, waiting, clock_offset_ms }`, or 503 when the database is slow or down, as Kubernetes separates the two probes.

### Clock (wave 5 fix phase)

The server's clock follows the database's (`apps/api/src/clock.ts`): at start and every 30 s it reads `clock_timestamp()`, halves the round trip as an NTP client does, and anchors to it, carrying the time forward on the process's monotonic clock between reads. So the record's times agree with the database's own, and a step in the host's wall clock (an NTP correction, a resumed virtual machine, a clock set hours ahead) never dates an entry in the future: wave 5 quality found a process 6 hours ahead wrote decisions 6 hours ahead, then clamped the next ones to them (X-N2). When the host's wall clock is more than 2 s from the database's, the server logs `clock.drift` once, and `clock.agrees` once it comes back; `/readyz` reports the offset. Sign-in tokens are still checked against the host's own clock, so a host far off still needs its time fixed.

The dev profile alone may shift its clock, to watch deadlines, reminders, and expiries fall due without waiting: `OFRECORD_DEV_CLOCK_SHIFT` from the start, or `/dev-clock` while it runs (`curl -X POST localhost:3001/dev-clock -H 'content-type: application/json' -d '{"shift":"10d"}'`; `GET` reads it, `0` puts it back). The service, the worker, and the record follow it; the database's `now()` and the identity provider do not, so sign-in keeps working. It replaces the `--import` preload that replaced `Date` in the whole process.

### Logs (wave 5 fix phase)

The `stdout` adapter writes one JSON line per request as it ends (`apps/api/src/access-log.ts`): `at`, `request_id` (the `X-Request-Id` the response carries), `method`, `route` as registered (`/email/:link`, never the path, which can carry an emailed link's token, nor the query, which can carry a code), `status`, `ms`, and a `note` a handler sets on a refusal (`sign_in.failed: invalid_token`). `/healthz` and `/readyz`, which a load balancer polls, are left out. A 5xx also writes its error with the request id, as before.

### Timestamp authority (wave 5; owner decision 2026-10-14)

The Audit package's seal is PAdES baseline B-T where the profile names an RFC 3161 authority: `adapters.timestamps: "rfc3161"` with exactly one entry in `allowed_services.timestamps`, `{ "adapter": "rfc3161", "url": "http://timestamp.digicert.com", "trust_anchors": "-----BEGIN CERTIFICATE-----…" }`, the only address the adapter (`packages/adapters/tsa`) posts to, and the authority certificate every token must chain to, pinned as PEM: its root (DigiCert Trusted Root G4 for DigiCert's), or a CA under it. `revocation_hosts` lists the hosts its certificates name for OCSP and CRLs (`["ocsp.digicert.com", "crl3.digicert.com"]` for DigiCert's), which the adapter alone may call to gather the seal's long-term validation data; a certificate naming another host refuses the seal, so the egress rule a boundary builds from this list is the whole of what sealing reaches. The loader refuses a profile that selects `rfc3161` without listing its authority, or lists one it does not select. Every shape may name one or none: SaaS names an authority on Adobe's trust list, a boundary its agency's own, inside or outside, or none, and then each package says plainly that it carries no trusted timestamp ([Audit package](audit-package.md), The seal). Most authorities answer over plain HTTP. That is safe because each token is verified against the pinned certificate before its time is used ([Audit package](audit-package.md), The seal), not because it is signed: a token from anyone else on the path is refused. The dev profile names none, so local packages say so; the tests stamp with a fake authority (`@ofrecord/ports/testing`).

### Transcription endpoint (wave 6)

An agency's own speech service is reached through OfRecord's speech endpoint protocol, version 1, over one WebSocket per capture, at `SPEECH_ENDPOINT_URL` with the key as a bearer token. The API sends `{"type":"start","language","encoding":"linear16","sample_rate_hertz":16000,"offset_ms":{"0":n,"1":n}}` and waits for `{"type":"ready","model":{"name","version"}}`; then each audio frame is a binary message of one channel byte (0 the capturing person's microphone, 1 the rest of the meeting) and 16-bit little-endian PCM at 16 kHz. The endpoint answers `{"type":"interim","channel","text"}` and `{"type":"final","channel","start_ms","end_ms","text"}`, times counted from the start of that connection's audio on the channel. After `{"type":"end"}` it sends its last finals, then `{"type":"done"}`, and closes; `{"type":"error"}` ends the stream. At startup the API connects once and sends `{"type":"describe"}`, which the endpoint answers `{"type":"description","model":{"name","version"}}`; an endpoint that cannot be reached or does not name its model leaves capture unavailable until a restart. The endpoint keeps no audio and no text once a stream ends.

### Signing certificates (wave 5; owner decision 2026-10-14)

Each deployment seals its Audit packages with its own signing key through the KMS port ([Security](security.md), Signing keys). What a PDF reader trusts is the certificate for that key, chosen per shape:

| Shape | Signing key | Certificate |
|---|---|---|
| Dev | local key file (`OFRECORD_DATA_DIR/signing-keys`) | self-signed, issued by the local adapter; readers say the signer is unknown |
| SaaS (and Government SaaS) | Cloud KMS, `EC_SIGN_P256_SHA256`, per deployment | a document-signing certificate from a CA on Adobe's Approved Trust List (AATL), issued for the KMS key's public key, so Acrobat shows the seal as trusted with no setup |
| State and local | Cloud KMS, customer-managed | the customer's AATL or Federal PKI certificate, else the SaaS certificate's issuer for that key |
| Federal civilian, IL5 | the agency's or component's KMS | the agency's Federal PKI (FPKI) certificate for its key, through the KMS port: the agency holds what seals its record, and readers inside the government trust the Federal Common Policy root |

The certificate chain is configuration of the KMS adapter, read with the key (`signingKeys().certificates`), never a file the service holds. A rotation brings a certificate for the new key.

**Launch checklist.** Before a shape goes live, and before each rotation:

1. Procure the certificate: the AATL document-signing certificate for SaaS; the agency's FPKI certificate for a boundary, requested by the agency for the KMS key's public key.
2. Load the chain into the KMS adapter's configuration and check `GET /verify/keys` lists it with the key.
3. Name the timestamp authority in the profile (or record that the boundary names none), seal one package, open `package.pdf` in Adobe Acrobat Reader, and confirm the signature panel shows the signer as trusted and the signature timestamped; check `manifest.sig` and `package.tsr` with OpenSSL as "How to check" says.
4. Record the key's fingerprint and the certificate's serial in the deployment's change record.

Until step 1 is done a deployment seals with a self-signed certificate, which proves the package unchanged but leaves the signer unknown to a reader: acceptable in dev and a pilot, never at launch.

## Deployment kit (boundary shapes)

Signed image, SBOM, scan report, IaC module, an egress rule built from the allowed-service list and, for the services not yet on it, the Allowed services table, with its control statement, install and upgrade runbook with skipped-version migration evidence, NIST 800-53 High application-layer control statements, VPAT, offline entitlement file.
