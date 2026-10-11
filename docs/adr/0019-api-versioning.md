# ADR 0019: API versioning

**Status:** Accepted, 2026-10-11. The owner made the decisions below on 2026-10-11; this record writes them down with the mechanisms they need. Settles the API versioning question [ADR 0018](0018-integrations-and-the-extension-platform.md) left open (section 9), and narrows its webhook payload (section 3, Thin) to the body below. Replaces the rule "Breaking changes mean `/api/v2/` alongside" in [API and MCP surface](../api-surface.md), REST conventions.

## Context

Phase 2 publishes the REST API, webhooks, and the first MCP release. Nothing outside the product depends on the API yet, so this is the cheapest moment to choose how it changes. The rule today is a path major: `/api/v1/`, and `/api/v2/` beside it for a breaking change. There is no version header, no way to ask a deployment what it serves, and no record of when a field or value was added.

OfRecord has two compatibility problems, not one:

- **An old client calls a newer server.** An integration written in 2026 keeps calling SaaS in 2028. The server knows every shape it ever served, so the server can fix this: by changing only additively, and by converting a response back to the shape the client was written for. Stripe, Shopify, and GitHub's REST API solve this problem.
- **A new client calls an older server.** An App built against SaaS today calls an agency's own deployment running a 2026 release in 2029. ADR 0005 already accepts that "version skew is permanent". The old server cannot know what came after it, so only the client can fix this: the server says what it serves, the client says what it needs, and a mismatch fails loudly. GitHub Enterprise Server, Kubernetes, Atlassian Data Center, and Microsoft Graph's government clouds live with this problem.

A request has three layers: its **shape** (field names, nesting, types, status codes), its **meaning** (what a value asserts: `approved` means the reviewer approved; `on_behalf_of` means a delegate acted for someone else), and the **rules** (the engine's satisfaction rules, authorization, safety tiers, Drafts). For an audit product only the shape may vary by version. Two meanings of "approve" alive at once, chosen by a header, would make the legal record depend on which client wrote it.

The study also found a defect. `execute` parses every input with the contract's zod schema in its default mode (`packages/service/src/registry/execute.ts:57`), and zod's default object mode silently drops fields it does not know. A client that sends `on_behalf_of` to a deployment built before delegation would have its decision recorded as the caller's own act, with no error. The request means one thing and is recorded as another, which is the worst failure an audit product can have.

Some terms used here, in plain words:

- An **API version** is a date, the date of the release that introduced its shape, such as `2026-10-11`. The docs always say "API version", since "version" alone already means a Case's version, a Process version, and a Document Version.
- A **change module** is a small piece of code that converts a response from the current shape back to an older one, and an older request forward to the current one, for one breaking change.
- A **deployment** is one running OfRecord: SaaS, or an agency's own install inside its boundary.
- A **credential** is what a caller signs in with outside the web app: an API token, an OAuth client, or an App's Installation.

**Evidence** (`~/dev/research/platforms/api-versioning.md` and its notes in `~/dev/research/platforms/versioning/`, 2026-10-11):

- Stripe: dated versions, a response built at the current shape and walked back through one module per breaking change, side effects avoided in modules, big redesigns moved to new resources (PaymentIntent beside Charge), thin events (`versioning/stripe-twilio.md`; https://stripe.com/blog/api-versioning, https://docs.stripe.com/api/versioning, https://docs.stripe.com/upgrades, https://docs.stripe.com/webhooks/migrate-snapshot-to-thin-events).
- GitHub REST: calendar versions in `X-GitHub-Api-Version`, kept 24 months after their successor, one breaking version in 3.3 years; GitHub Enterprise Server learns a new version about a release late, and clients detect missing features only by a 404 (`versioning/github-atlassian.md`; https://docs.github.com/en/rest/about-the-rest-api/api-versions, https://docs.github.com/en/rest/about-the-rest-api/breaking-changes, https://docs.github.com/en/enterprise-server@3.19/rest/about-the-rest-api/api-versions).
- Shopify serves an expired version's requests at a newer version with only a warning header, and Jira Cloud removed `/search` inside its v3; both produced breakage reports (`versioning/shopify-salesforce-msgraph.md`, `versioning/github-atlassian.md`; https://shopify.dev/docs/api/usage/versioning, https://developer.atlassian.com/platform/marketplace/atlassian-rest-api-policy/).
- Microsoft Graph hides new enum members from clients that did not opt in ("evolvable enums"), and its government clouds expose different surfaces under the same version with no machine-readable answer (`versioning/shopify-salesforce-msgraph.md`; https://learn.microsoft.com/en-us/graph/api/subscription-post-subscriptions?view=graph-rest-1.0, https://github.com/microsoftgraph/msgraph-metadata).
- Kubernetes: one current internal shape with generated conversions to each served version, round trips tested, discovery that clients read before calling (`versioning/google-k8s-protobuf-openapi.md`; https://kubernetes.io/docs/concepts/overview/kubernetes-api/, https://kubernetes.io/docs/reference/using-api/deprecation-policy/). Google's guidance on what breaks a client (https://google.aip.dev/180, https://google.aip.dev/181, https://google.aip.dev/185). zod's object modes (https://zod.dev/api).
- Linear ships no API versions and 29 SDK majors in 2026; Slack retires methods by app cohort; MCP has dated protocol revisions and no tool versions, and the proposals to version tools were closed (`versioning/slack-linear-mcp-events.md`; https://github.com/modelcontextprotocol/modelcontextprotocol/issues/3422, https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md, https://github.com/cloudevents/spec/blob/main/cloudevents/primer.md).

## Decision

### 1. A path major for a redesign, a dated API version for everything else

- **`/api/v1` stays.** A new path major is only for a redesign of the whole API, expected never or once a decade, as Stripe's `/v2`.
- **Every release carries a dated API version.** A client names it in the request header `OfRecord-Api-Version`. Every response, errors included, echoes the API version it was served at in `OfRecord-Api-Version`, and the build in `OfRecord-Release`.
- **Change within an API version line is additive only:** a new operation, an optional input field, an output field, a response header, an event type, or an enum value (section 5). Clients must ignore output fields, event types, and headers they do not know.
- **Breaking is:** removing or renaming anything; changing a type, a default, or a status code; making an input required or tightening its validation; changing the error shape.

### 2. Breaking change ships as a dated change module, and rarely (F1)

- **The first policy is to avoid breaking changes.** A change of meaning is never a breaking change of an old name: it gets a new name, a new field, value, or operation, and the old name keeps its old meaning until it is retired, as Stripe added PaymentIntent beside Charge.
- **An unavoidable breaking change ships as a change module**, dated with the release that makes it, at most twice a year. It is not a new path major. A module is registry data beside the contracts it affects: its date, a title and a plain reason for the changelog, the operations and events it affects, and its two conversions. OpenAPI for each API version, client types, and the changelog are generated from the registry and the modules.
- **Handlers only ever see and produce the current shape.** At the router's edge an older request is converted forward, and the response is converted back through each module dated after the caller's API version, newest first.

### 3. Versions change shape, never meaning or rules

Engine rules, authorization and row-level security, safety tiers, the `assistant` field and Drafts of ADR 0017, and audit fields never vary by API version. Every caller gets the deployment's current rules, whatever API version it names. A change module that would need a side effect, or a different answer from the engine, is refused in review: that change needs a new name instead.

### 4. The pin and its resolution (F2, F3)

- **Pinned per credential, when it is created.** An API token records the deployment's newest API version when it is made, an OAuth client when it is added to the Organization's list, and an Installation when it is installed (the API version the App's manifest names, which the deployment must serve). A request without the header is served at its credential's API version. Moving a pin forward is an explicit change by the credential's owner, recorded in the audit log.
- **The header overrides the pin** for that one request.
- **The web app** ships with its server and always sends the server's own newest API version.
- **A request is never silently moved forward.** It is served at exactly the API version it named or its credential holds, or it fails:
  - an API version newer than the deployment knows, or a date that is not an API version, answers 400 `unsupported_api_version`;
  - an API version the deployment no longer serves answers 410 `api_version_retired`;
  - each answer's message names the API versions served: "This deployment serves API versions 2026-10-11 to 2027-03-31." A client built against newer SaaS learns at once that it is talking to an older deployment.
- **On SaaS an API version is kept for 24 months after its successor**, the next API version that carries a breaking change. A deprecated operation or field answers `Deprecation`, `Sunset`, and `Link` headers before then, and its use is counted per credential for the Organization's administrators.
- **An agency's deployment serves what its release supports.** It never drops an API version on its own; its oldest moves only when the agency upgrades.

### 5. Enums are open, and an older pin sees `unknown` (F5)

Every enum in the API is documented as open: a client must handle a value it does not know. Each value carries the API version it arrived in. A client pinned to an API version before a value existed receives the reserved value `unknown` in its place, never the nearest old value, so an old integration is told honestly "a state you do not know", as Microsoft Graph's evolvable enums do. Error codes, refusal codes, and event types are open the same way, and a client handles an unknown one by its `message`. `unknown` is reserved in every enum before the first public API version, since adding it later would itself be breaking.

The server stays strict about what it stores: a stored value outside an enum's list still fails the read as a bug.

### 6. Webhooks are thin (F4)

A webhook body is the event's id, its type, the API version of the subscription (its owner's pin when it was created), the time it was created, and the ids of the rows it names: subject, Project, and Case. It carries no content, `case.command_applied`'s history entry included. The receiver reads the current rows with its own credential, at its API version, so webhooks need no versioning of their own and change modules never touch them. The events stream the web app reads keeps its envelope for the life of `/api/v1`; `get-sync-delta` answers rows at the caller's API version like any read.

### 7. Discovery, and Apps that declare what they need

- **`get-meta` (`GET /api/v1/meta`)** says what a deployment serves, to any signed-in caller: `release`, the build; `api_versions`, each served one with whether it carries a breaking change, the newest, and the oldest; `operations`, each present operation with the API version it arrived in and any deprecation; `features`, what the deployment and the caller's Organization make available that no API version expresses, such as whether a model adapter is present, inbound mail, webhooks, and `mcp_tier4_enabled`; and `toolsets`, the MCP toolsets offered.
- **Apps declare what they require.** An App's manifest, and later its bundle (ADR 0018, section 7), names its API version and what it requires: operations and features without which it cannot work. Installing it on a deployment that lacks one is refused with a plain sentence naming what is missing: "Expense sync needs `list-assignments` and API version 2027-03-31 or later. This deployment serves API versions up to 2026-10-11."
- This is what makes an App built against SaaS work against an older agency deployment: it either installs and works, or is refused before anything runs. A client may check a single need at runtime from the same answer.

### 8. MCP

- **Tools follow the deployment's newest API version.** A model reads the tool list every session, so a rename costs it nothing; there is no API version pin on MCP.
- **A renamed or merged tool keeps an alias** for its old name, resolved with a warning in the tool result, kept on SaaS for the same 24 months.
- **A tool's output schema** follows the rules of section 1; its description may improve freely.
- **The MCP protocol version** is negotiated as the MCP specification says. Where the protocol has a discovery call, OfRecord answers it with what `get-meta` answers.
- Tiers, `assistant`, and Drafts are never versioned (section 3). A tool whose tier rises is drafted for every client at once.

### 9. Testing

- **A breaking-change check in CI.** Each pull request diffs the registry's OpenAPI against the snapshot committed for each served API version. A breaking difference fails unless a change module at an unreleased date declares it, and a new operation, field, or enum value without the API version it arrives in fails.
- **A round-trip test for each change module:** each output fixture converted back validates against the older shape, and each older input converted forward validates against the current one.
- **A strict-input test** over every contract: an unknown field is refused.

### 10. Build now, before the public API ships

The first slice, about three to five days:

1. **Reject unknown input fields.** This is a defect, fixed first: every contract input refuses a field it does not know with 400 `invalid`, its issue at the field ("OfRecord does not know this field."), with the strict-input test. It fixes the silent drop whatever else is built.
2. **The `OfRecord-Api-Version` header and its echo,** with `OfRecord-Release`, the first API version named, unknown dates refused, and the API version recorded on API tokens, OAuth clients, and Installations when they are made.
3. **`since` markers in the registry** on contracts, input and output fields, and enum values; today's all default to the first public API version, with a test that nothing is missing one.
4. **Open enums with `unknown`** reserved in every output enum, and the tolerance rules written in [API and MCP surface](../api-surface.md).
5. **The discovery endpoint,** `get-meta`.
6. **The breaking-change check** in CI against the committed snapshot.

The change-module engine (the modules, the conversions at the router's edge, OpenAPI per API version, round-trip tests, and the generated changelog) waits for the first real breaking change. GitHub built its version support in 2022 and shipped its first breaking version in 2026. Item 2 exists from the start, so that retrofit never has to invent an API version for the time before versioning.

With the App platform: manifests declaring what they require, the refusal at install, and the deployment kit's upgrade check, which lists every credential that used an API version below the new oldest in the last 90 days.

### 11. Open questions

- **SDKs.** Whether to publish generated SDKs; if so, their own version numbers are kept separate from API versions.
- **MCP pins.** Whether a scripted MCP client that reads output schemas may pin an API version. Settled by the first real MCP integrations.
- **Calls between deployments.** Shares and monitoring edges may one day link a SaaS Organization to an agency's deployment; such calls need discovery and declared needs in both directions.
- **The features list.** Who owns what `features` lists, kept short and stable since it is itself a contract.

## Alternatives considered

- **A path major only, `/api/v2` beside `/api/v1`, today's rule (F1-B), rejected.** Nearly free until the first break; then two whole surfaces live for years, and every integration at every agency is rewritten and authorized again at once. It is also blind to the new-client, old-server problem.
- **Stripe's model alone, an API version pinned per Organization, rejected.** One administrator's upgrade would change every integration's shape at once, on an agency's deployment every integration in the boundary, and Stripe itself advises pinning in code. It does nothing for an old server, and Stripe's "never retire" is a cost a small team should not take on.
- **No versions, deprecations only, as GraphQL APIs and Linear do, rejected.** An integration's meaning would change on OfRecord's date, not when the agency authorizes it again; Linear's integrators absorbed 29 SDK majors this year.
- **Kubernetes' versioned resources, rejected.** Built for many teams evolving resources independently. Its two best ideas, one current shape with generated conversions and discovery, are taken without versioning each resource.
- **Moving an expired API version's requests forward with a warning, as Shopify does, rejected.** It changes shape silently, the failure an audit product must not have.
- **Sending a new enum value to every client and trusting it to cope (F5-B), rejected.** A strict generated client fails, and a lax one may branch wrongly: a silent change of meaning. Treating every new value as breaking (F5-C) was rejected as too slow: every new Requirement status would wait for a breaking release.
- **Webhooks carrying content at the subscription's API version (F4-B), rejected.** Every change module would also have to convert events, and upgrading a subscription would need Stripe's two-endpoint routine.

## Consequences

- The registry gains `since` on contracts, fields, and enum values, an alias list on contracts, deprecation data, and later the change modules. Every surface reads them: REST, OpenAPI, MCP, and client types.
- `errorCodes` gains `unsupported_api_version` (400) and `api_version_retired` (410). API tokens, OAuth clients, and Installations each gain a pinned API version.
- `apps/api/openapi.json` becomes one committed snapshot per API version, and the breaking-change check joins CI's enforcement scripts.
- A breaking change costs a module and its round-trip tests, kept for 24 months after its successor on SaaS and as long as an agency runs the release that has it. That cost is what makes avoiding breaking changes the first policy.
- [ADR 0018](0018-integrations-and-the-extension-platform.md)'s layer 6, the Power Platform connector, may ship: it is generated against a pinned API version. Its webhook body is the thin body of section 6.
- Specifications changed on acceptance: [API and MCP surface](../api-surface.md) (REST conventions, API versions, webhooks, MCP), [Roadmap](../roadmap.md) (the first slice in Phase 2), ADR 0018's status and section 9, and `DECISIONS.md`.
