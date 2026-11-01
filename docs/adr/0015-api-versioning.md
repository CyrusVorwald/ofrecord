# ADR 0015: API versioning

## Context

OfRecord has two compatibility problems, not one:

- **An old client calls a newer server.** An integration written in 2026 keeps calling SaaS in 2028. The server knows every shape it ever served, so the server can fix this: by changing only additively, and by converting a response back to the shape the client was written for.
- **A new client calls an older server.** An App built against SaaS today calls an agency's own deployment running a 2026 release in 2029. [ADR 0005](0005-agency-boundary-delivery.md) already accepts that version skew is permanent. The old server cannot know what came after it, so only the client can fix this: the server says what it serves, the client says what it needs, and a mismatch fails loudly.

A request has three layers: its **shape** (field names, nesting, types, status codes), its **meaning** (what a value asserts: `approved` means the reviewer approved; `on_behalf_of` means a delegate acted for someone else), and the **rules** (the engine's satisfaction rules, authorization, safety tiers, Drafts). For an audit product only the shape may vary by API version. Two meanings of "approve" alive at once, chosen by a header, would make the legal record depend on which client wrote it.

The service parses every input with its contract's zod schema in zod's default object mode, which silently drops fields it does not know. A client that sends `on_behalf_of` to a deployment built before delegation would have its Decision recorded as the caller's own act, with no error. The request means one thing and is recorded as another, which is the worst failure an audit product can have.

Some terms used here, in plain words:

- A **change module** is a small piece of code that converts a response from the current shape back to an older one, and an older request forward to the current one, for one breaking change.
- A **deployment** is one running OfRecord: SaaS, or an agency's own install inside its boundary.
- A **credential** is what a caller signs in with outside the web app: an API token, an OAuth client, or an App's Installation.

## Decision

Values and sentences are in [DECISIONS.md](../../DECISIONS.md), the entry on Values the ADRs rely on; the header, the fields, and the lists of what may change in [API and MCP surface](../api-surface.md), API versions and MCP; open questions in [OPEN_QUESTIONS.md](../../OPEN_QUESTIONS.md), questions 30 to 33.

### 1. A path major for a redesign, a dated API version for everything else

- **`/api/v1` stays for the life of the API.** A new path major is only for a redesign of the whole API, expected never or once a decade. All other change is made by dated API version within `/api/v1`.
- **An API version is a date:** the date of the release that introduced its shape, such as `2026-10-11`. Until the public API ships there is one, `2026-10-11`, and a change to the contract rewrites its snapshot (section 11); once it ships, each release that changes the contract dates a new API version (amended 2026-11-01, quality api R-1). How a request names its API version, and how every response echoes the one it was served at, is in [API and MCP surface](../api-surface.md), API versions, Header and echo.
- **Change within an API version line is additive only:** a new operation, an optional input field, an output field, a response header, an event type, or an enum value (section 7). Clients read tolerantly ([API and MCP surface](../api-surface.md), API versions, Tolerant reading), and what is breaking is listed there under What may change.

### 2. Breaking change is avoided first, and otherwise ships as a dated change module

- **The first policy is to avoid breaking changes.** A change of meaning is never a breaking change of an old name: it gets a new name, a new field, value, or operation, and the old name keeps its old meaning until it is retired.
- **An unavoidable breaking change ships as a change module**, dated with the release that makes it, and rarely: at most as often as [DECISIONS.md](../../DECISIONS.md) allows. It is never a new path major. A module is registry data beside the contracts it affects, in the one registry from which the router, the OpenAPI document, the MCP tool list, and the client types are generated ([ADR 0004](0004-modular-monolith-on-postgres.md), section 6): its date, a title and a plain reason for the changelog, the operations and events it affects, and its two conversions, an older request forward and the current response back.
- **Handlers only ever see and produce the current shape.** At the router's edge an older request is converted forward, and the response is converted back through each module dated after the caller's API version, newest first. This is one current shape with conversions.
- **No change module exists before the public API ships.** Wave 7 built the engine and four modules for a second API version, `2026-10-21`; both were removed before launch, since no caller held the older shape (quality api R-1, 2026-11-01; the engine, with `absorbedByModules` in `tools/lib/openapi-diff.ts` and the router's calls, is at commit 231fecd6, to restore from when the first breaking change after launch needs it, with the check excusing only the paths a module declares).
- **A tightened input check is dated, and read against the request's version.** Tightening the validation of an input a caller could send before is breaking (`docs/api-surface.md`, What may change). Such a check is not a shape a conversion can carry, so the router will pass the request's API version into the operation's context, and the service read it against the version the check arrived in: a caller pinned earlier keeps the check of its version, by design, as a pin keeps the rules it was written against. A caller that pins nothing (the web app, MCP, the worker) runs at the newest version, and a Draft held from a pinned call is judged at the newest version when it is sent. None is dated before the public API ships; the email and phone check of wave 7 applies to every caller (quality api R-1).
- **The registry records what each API version needs.** It gains `since` on contracts, fields, and enum values, an alias list on contracts, deprecation data, and later the change modules, and every surface reads them: REST, OpenAPI, MCP, and client types. OpenAPI for each API version, the client types, and the changelog are generated from the registry and the modules.

### 3. API versions change shape, never meaning or rules

Engine rules ([ADR 0002](0002-pure-engine-verification-on-save.md)), authorization and row-level security ([ADR 0008](0008-authorization-in-row-level-security.md)), safety tiers, every rule of [ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md) and [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md) (the `sensitive` and `agent` fields, permission rules, modes, the judge, and Drafts), and audit fields never vary by API version. Every caller gets the deployment's current rules, whatever API version it names, with one dated exception: an input check tightened in a later version is read against the request's version (section 2), since refusing a value an older caller could send is itself the breaking change this record forbids. A change module that would need a side effect, or a different answer from the engine, is refused in review: that change needs a new name instead (section 2).

### 4. Each credential holds a pin, and a request is served exactly or fails

- **The API version is pinned per credential, when the credential is created**, not per Organization. An API token records the deployment's newest API version when it is made, an OAuth client when it is added to the Organization's list of clients ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 9), and an Installation when it is installed ([ADR 0014](0014-integrations-and-the-extension-platform.md), section 1): the API version its App's manifest names, which the deployment must serve. A request that names no API version is served at its credential's. How a request names one for itself, and what the web app sends, is in [API and MCP surface](../api-surface.md), API versions, Header and echo.
- **Moving a pin forward** is an explicit change by the credential's owner, recorded in the audit log.
- **A request is never silently moved to another API version.** It is served at exactly the API version it named or its credential holds, or it fails with one of two refusals: one for an API version newer than the deployment knows, or a date that is no API version, and one for an API version the deployment no longer serves. Each names the API versions the deployment serves, so a client built against newer SaaS learns at once that it reached an older deployment. Their codes, statuses, and sentence are in [DECISIONS.md](../../DECISIONS.md).

### 5. How long an API version is served

- **On SaaS an API version is kept for a fixed time after its successor**, the next API version that carries a breaking change, rather than never retired. The period is in [DECISIONS.md](../../DECISIONS.md).
- **A deprecated operation or field** says so in its response headers until it is retired ([API and MCP surface](../api-surface.md), API versions, Retirement), and its use is counted per credential for the Organization's administrators.
- **An agency's own deployment**, whose version skew [ADR 0005](0005-agency-boundary-delivery.md) accepts as permanent, serves every API version its release supports. It never drops one on its own: its oldest moves only when the agency upgrades.
- **Retiring an API version deletes its snapshot** (`apps/api/openapi/<version>.json`) in the change that stops serving it, with the reason in that change and in [DECISIONS.md](../../DECISIONS.md). The compatibility check (section 11) fails on a snapshot whose API version the document no longer serves, so a version dropped from the list is never dropped silently (amended 2026-10-31).

### 6. Inputs are strict

Every contract input refuses a field it does not know, its issue at that field, so a field a newer client sends to an older deployment is never silently dropped. This ends the defect the Context describes, in which a Decision made for someone else is recorded as the caller's own act, whatever else of this record is built. The refusal's code and sentence are in [DECISIONS.md](../../DECISIONS.md) and [API and MCP surface](../api-surface.md), API versions, Strict inputs; that it is fixed first is the [Roadmap](../roadmap.md)'s, Phase 2.

### 7. Enums are open, and an older pin sees a reserved value

Every enum in the API is documented as open: a client must handle a value it does not know. Error codes, refusal codes, and event types are open the same way, and a client handles an unknown one by its `message`. Each value carries the API version it arrived in (`since`, section 2). A client pinned to an API version from before a value existed receives a reserved value in its place, never the nearest old value, so an old integration is told honestly "a state you do not know". The reserved value's name is in [DECISIONS.md](../../DECISIONS.md). It is reserved in every output enum before the first public API version, since adding it later would itself be breaking; its place in the first slice is the [Roadmap](../roadmap.md)'s, Phase 2.

### 8. Webhooks sit outside API versioning

A Webhook carries only ids ([ADR 0011](0011-events-are-the-replication-log.md)), and its receiver reads the current rows with its own credential, at its own API version. So Webhooks need no versioning of their own, and change modules never touch them.

### 9. Discovery, and Apps that declare what they need

- **One discovery read, `get-meta`, open to any signed-in caller, says what a deployment serves:** its build; the API versions it serves; each operation present, with the API version it arrived in and any deprecation; and the features the deployment and the caller's Organization make available that no API version expresses. Its fields and the features it lists are in [API and MCP surface](../api-surface.md), API versions, Discovery; who owns that list is [open question 33](../../OPEN_QUESTIONS.md). A client may check a single need at runtime from the same answer.
- **Apps declare what they require.** An App's manifest, and later its bundle ([ADR 0014](0014-integrations-and-the-extension-platform.md), section 6), names its API version and what it requires: the operations and features without which it cannot work. Installing it on a deployment that lacks one is refused with a plain sentence naming what is missing, which [DECISIONS.md](../../DECISIONS.md) holds.
- This is what makes an App built against SaaS work against an older agency deployment: it either installs and works, or is refused before anything runs.

### 10. MCP

- **Tools follow the deployment's newest API version.** A model reads the tool list every session, so a rename costs it nothing; there is no API version pin on MCP.
- **A renamed or merged tool keeps an alias** for its old name, resolved with a warning in the tool result, kept on SaaS as long as an API version is kept (section 5).
- **A tool whose tier rises is drafted for every client at once**, since tiers and every rule of ADRs 0013 and 0017 are never versioned (section 3).
- How a tool's output schema and description may change, and how the protocol's version and discovery call are answered, is in [API and MCP surface](../api-surface.md), MCP.

### 11. Testing

- **A breaking-change check in CI.** Each pull request diffs the registry's OpenAPI against the snapshot committed for each served API version. A breaking difference fails unless a change module at an unreleased date declares it, and a new operation, field, or enum value without the API version it arrives in fails. Since every response enum is open (section 7), a value added to one is an addition, not a break; the generated document marks each open enum (`x-ofrecord-open-enum`) and the check fails only a value added to an enum not so marked, while a request enum that loses a value still breaks (amended in wave 5, 2026-10-15).
- **A round-trip test for each change module:** each output fixture converted back validates against the older shape, and each older input converted forward validates against the current one.
- **A strict-input test over every contract:** an unknown field is refused (section 6).

## Alternatives considered

- **A path major only, `/api/v2` beside `/api/v1` for a breaking change (F1-B), rejected.** Nearly free until the first break; then two whole surfaces live for years, and every integration at every agency is rewritten and authorized again at once. It is also blind to the new-client, old-server problem.
- **An API version pinned per Organization alone, rejected.** One administrator's upgrade would change every integration's shape at once, on an agency's deployment every integration in the boundary. It does nothing for an old server, and never retiring an API version is a cost a small team should not take on.
- **No versions, deprecations only, rejected.** An integration's meaning would change on OfRecord's date, not when the agency authorizes it again.
- **Versioning each resource separately, rejected.** It suits many teams evolving resources independently. Its two best ideas, one current shape with generated conversions and discovery, are taken without versioning each resource.
- **Moving an expired API version's requests forward with a warning, rejected.** It changes shape silently, the failure an audit product must not have.
- **Sending a new enum value to every client and trusting it to cope (F5-B), rejected.** A strict generated client fails, and a lax one may branch wrongly: a silent change of meaning. Treating every new value as breaking (F5-C) was rejected as too slow: every new Requirement status would wait for a breaking release.
- **Webhooks carrying content at the subscription's API version, rejected.** Every change module would also have to convert events, and upgrading a subscription would need two endpoints run side by side.

## Consequences

- API tokens, OAuth clients, and Installations each record a pinned API version, and the closed list of error codes gains the two refusals of section 4.
- When the breaking-change check is built, today's one committed OpenAPI document becomes one snapshot per served API version, and the check joins the enforcement scripts [CLAUDE.md](../../CLAUDE.md) lists for CI.
- A breaking change costs a module and its round-trip tests, kept on SaaS as long as the API version before it is served and on an agency's deployment as long as the agency runs the release that has it. That cost is what makes avoiding breaking changes the first policy.
