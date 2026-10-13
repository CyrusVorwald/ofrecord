# ADR 0011: Integrations and the API: public registries, Apps and events, chat approvals, MCP, and API versioning

**Status:** Accepted. Consolidates ADRs 0011, 0015, 0018, and 0019 on 2026-10-13; each part keeps the date it was first accepted, given in its section; the records it replaces are in the repository's history. The owner made the integration and versioning decisions on 2026-10-11, and revised the integration ones the same day: Slack in Phase 2, and private apps approved by the Organization's own administrator. New ports, adapters, and runtime imports follow [ADR 0002](0002-architecture.md). Webhooks deliver the events of [ADR 0003](0003-writes-sync-and-undo.md) with no content, as its payload rule asks, in the body section 4 sets; chat cards keep its rule that a command shows only confirmed state. [ADR 0005](0005-agency-boundary-delivery.md) sets the boundary rules applied here, and its permanent version skew is what sections 9 to 13 answer. Every host the API calls is on the allowed-service list of [ADR 0009](0009-models-and-checks.md). [ADR 0017](0017-people-and-agents-decide.md) decides what a person's outside client and an Agent OfRecord runs may do, and how a Draft is confirmed, including from a chat card.

## Context

OfRecord meets the systems around it in five ways: the public registries its templates read, outside systems that send requests and hear decisions, the chat tools where approvers already work, MCP clients, and the API all of them call.

**Public registries.** The subrecipient monitoring templates rest on facts in public registries. The Federal Audit Clearinghouse (FAC) holds when a subrecipient's single audit was accepted, what it expended, and whether it carries findings; SAM.gov holds exclusions. Open were how a registry's answer reaches a Case, what the System may do with it, and whether the System may start a Case. The owner allowed the last, as the System and behind a Project setting (2026-10-10; the DECISIONS.md entry **The owner's answers on the subrecipient monitoring plan, 2026-10-10**). A Project's audit watch is the first use ([API and MCP surface](../api-surface.md), Organization).

**Integrations.** The owner decided on 2026-10-11 that OfRecord meets approvers where they are: Microsoft Teams first, then Slack. Other systems should send requests in, hear decisions back, and supply Evidence, and partners should one day extend the product. Four things are not in question. One registry serves every surface, and no route exists outside it. Decisions are commands under the Case lock and never optimistic (product principle 4). No outside system decides a review or approval. A boundary install makes no outbound call its profile does not list, and accepts no inbound path the agency has not authorized.

**The API.** Phase 2 publishes the REST API, Webhooks, and the first MCP release. Nothing outside depends on the API yet, so this is the cheapest moment to choose how it changes. There are two compatibility problems. An old client calls a newer server: the server knows every shape it served, so it can change only additively and convert a response back to the shape the client was written for, as Stripe and GitHub do. A new client calls an older server: an App built against SaaS calls an agency's deployment years behind, so the server must say what it serves, the client what it needs, and a mismatch must fail loudly, as GitHub Enterprise Server and Kubernetes have to.

A request has three layers: its **shape** (names, nesting, types, status codes), its **meaning** (what a value asserts: `on_behalf_of` means a delegate acted for someone else), and the **rules** (the engine's, authorization, safety tiers, Drafts). In an audit product only the shape may vary by version: two meanings of "approve" alive at once would make the legal record depend on which client wrote it.

The API versioning study also found a defect. `execute` parses every input with the contract's zod schema in its default mode (`packages/service/src/registry/execute.ts`), which silently drops unknown fields. A client sending `on_behalf_of` to a deployment built before delegation would have its decision recorded as the caller's own act, with no error.

Terms, in plain words:

- **GCC** is government Microsoft 365 on commercial Azure. **GCC High** is a separate US government Microsoft 365 on Azure Government, at Defense Department Impact Level 4, and **DoD** the Defense Department's own, at Impact Level 5. **Entra ID** is Microsoft's identity service; a tenant is one organization's directory in it.
- **Universal Actions** is Teams' newer card button model: Teams posts the click to the app, which answers with a replacement card, and each person can see their own version. A Microsoft Graph **activity feed notification** is a line in a person's Teams activity feed that opens a page.
- A **Power Platform custom connector** is an OpenAPI file that lets Power Automate call an API. An agency imports it into its own tenant, where Microsoft runs it, in every government cloud. Power Automate is authorized at FedRAMP High; Zapier and Make are not FedRAMP authorized.
- An **API version** is a date, that of the release that introduced its shape. The documents always say "API version", since "version" alone already means a Case's, a Process's, or a Document's. A **credential** is what a caller signs in with outside the web app: an API token, an OAuth client, or an Installation.

Evidence, outside the repository:

- Chat (`~/dev/research/platforms/chat-surfaces.md` and `~/dev/research/platforms/chat/`, 2026-10-11). Vercel's Chat SDK 4.41.1, read at commit `14c812e` (https://github.com/vercel/chat), has only Teams' older buttons, answers a click with an empty reply so that Teams retries it (open issue #731), holds work after the reply in memory, and has no government cloud setting (`vercel-chat-sdk.md`). Teams posts every click to the bot over public HTTPS, and turning off public access "will unconfigure the Teams channels" (https://learn.microsoft.com/en-us/azure/bot-service/dl-network-isolation-how-to); GCC High and DoD bots are registered in Azure Government (https://learn.microsoft.com/en-us/azure/bot-service/how-to-deploy-gov-cloud-high); activity feed notifications go through Graph (https://learn.microsoft.com/en-us/graph/teams-send-activityfeednotifications) (`teams-platform-and-gov.md`). ServiceNow, Salesforce, Workday, Ramp, Brex, and Okta keep their own system as the record and the card as a copy (`approval-vendors.md`). Slack's terms make its Marketplace "the only appropriate channel for commercially distributing apps", "templatized one-off 'custom' apps" included (https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements; `slack-platform-deltas.md`).
- App platforms (`~/dev/research/platforms/app-platforms.md` and `~/dev/research/platforms/apps/`, 2026-10-11). GitHub Apps' own identity and re-approval when an app asks for more (`github.md`); Linear's `actor=app` (`linear.md`); Stripe's purpose per permission and remote-rendered UI that holds no credential (`stripe.md`, https://docs.stripe.com/stripe-apps/how-ui-extensions-work); Shopify's Remote DOM and its deterministic WebAssembly Functions (`shopify.md`, https://shopify.dev/docs/api/functions/latest); Figma's first plugin sandbox, escaped within months (`figma.md`, https://www.figma.com/blog/an-update-on-plugin-security/); Obsidian's plugins with full page access (`obsidian.md`); Power Platform custom connectors and their certification (`microsoft.md`); Zapier and Make, absent from the FedRAMP Marketplace data (`zapier-make.md`, https://raw.githubusercontent.com/GSA/marketplace-fedramp-gov-data/main/data.json); MCP's enterprise-managed authorization (`mcp-openai-apps.md`).
- The Attio App SDK, built and run live (`~/dev/research/attio/areas/x4-app-sdk-platform.md`, `~/dev/research/attio/flows/sdk-workflow-wait-for-callback.md`, `~/dev/research/attio/flows/sdk-uninstall.md`): its waiting workflow's callback URL is not authenticated and never expires, and uninstalling the app left a waiting run "Running" forever, under a warning that named neither its workflows nor its runs.
- `~/dev/research/takeaways/ofrecord.md`, "Ranked": items 1 (approve from Teams and Slack with the emailed page's rules) and 3 (nothing is silently undeliverable); adjacent capabilities 1 (requests in, decisions out), 3 (outside systems satisfy Requirements), and 14 (an extension platform, never Obsidian's model).
- API versioning (`~/dev/research/platforms/api-versioning.md` and `~/dev/research/platforms/versioning/`, 2026-10-11). Stripe's dated versions, walked back one module per breaking change, redesigns as new resources, and thin events (`stripe-twilio.md`; https://stripe.com/blog/api-versioning, https://docs.stripe.com/api/versioning, https://docs.stripe.com/webhooks/migrate-snapshot-to-thin-events). GitHub REST names its calendar version in a header and keeps one for a fixed time after its successor (https://docs.github.com/en/rest/about-the-rest-api/api-versions); GitHub Enterprise Server clients find a missing feature only by a 404 (`github-atlassian.md`; https://docs.github.com/en/enterprise-server@3.19/rest/about-the-rest-api/api-versions). Shopify moves an expired version's requests forward with only a warning header, and drew breakage reports (https://shopify.dev/docs/api/usage/versioning). Microsoft Graph's evolvable enums hide new members from clients that did not opt in (`shopify-salesforce-msgraph.md`). Kubernetes keeps one internal shape with generated conversions, and discovery read before calling (`google-k8s-protobuf-openapi.md`; https://kubernetes.io/docs/concepts/overview/kubernetes-api/); Google's guidance on what breaks a client (https://google.aip.dev/180); zod's object modes (https://zod.dev/api). Linear ships no API versions and 29 SDK majors in 2026, MCP's proposals to version tools were closed, and Standard Webhooks publishes the signing scheme (`slack-linear-mcp-events.md`; https://github.com/modelcontextprotocol/modelcontextprotocol/issues/3422, https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md).

## Decision

### 1. Public registries are read by polled ports and written as the System's own changes (2026-10-10; the start's channel 2026-10-11)

- A registry is read through a port whose adapters the profile selects ([ADR 0002](0002-architecture.md), section 5). Its hosts join the profile's allowed-service list, matched on host. Boundary shapes select a file adapter or none, and call nothing outside the boundary.
- A server job polls each watched Party and writes the difference between the registry's answer and the Record's Facts through `update-record`, the path a person uses, as the System on the registry's own channel (`fac` for the FAC). Evaluation never reads a registry, and no copy of the answer is stored.
- A registry's value never overrules a person's: the job writes a Fact only when it is empty or was last written on the registry's channel, so a Fact's channel says where it came from.
- The System sets raw Facts only, never a judgement, and never decides a Requirement.
- The System may start a Case on a timer: a subrecipient's next Audit year, once its fiscal year ends, behind the Project setting `starts_cases`, off until a manager turns it on. The timer, not the adapter, starts it, so a non-filer's clock runs, and the start works where no registry is read.
- The start is the System's own act. It runs the `start-case` handler, the path a person uses, as the System on channel `system`, with the values the timer knows: the Party, the Entity type copied from the latest Audit year, the Fiscal year end, and the Assistance listings from the Party's overlapping Subawards. Nothing the FAC answered goes into it. Its history wording is in the DECISIONS.md entry **P3's choices the public records plan left open, each the reversible one**.

### 2. Who an outside caller acts as (2026-10-11)

Every caller from outside acts in one of three ways, and the record names which.

| Kind | Credential | Actor in the record | Channel | What it may do |
|---|---|---|---|---|
| **As a person**: an OAuth or MCP client | the person's token, from the Organization's list of clients | the person | `api:<client>`, `mcp:<client>` | what [ADR 0017](0017-people-and-agents-decide.md) allows an outside client: it acts or drafts by tier and its Member's rules, and never decides a judgement |
| **As itself**: an App | its Installation's credential | its App Actor | `app:<slug>` | section 3 |
| **A first-party surface**: Teams, Slack, email | the person, through a connected Chat identity or an emailed link | the person | `teams`, `slack`, `email` | section 6: the person's own decision, as on the emailed page |

No App and no person's client decides a review or approval; on a first-party surface the person decides, as on the emailed page. This keeps the [Security](../security.md) row on a non-human Actor deciding one true for every outside caller by construction. The split follows GitHub Apps, Linear's `actor=app`, and Microsoft's line between application and delegated permissions. An Agent OfRecord runs is not an outside caller: it is its own Actor under ADR 0017.

### 3. Apps, App Actors, and Installations (2026-10-11)

An **App** is an integration registered under a slug and a name: a connector OfRecord ships, a customer's own system, or later a partner's bundle (section 14). An **Installation** is one App in one Organization: the Projects chosen, the Scopes granted, who approved them, and its credential. Each Installation has one **App Actor**, a kind beside the System and the Check Actor, named as the App is, so the history and the Audit package name the App and its channel.

- **Credential.** A client secret, stored as its hash, exchanged for a short-lived access token scoped to the Installation's Projects and Scopes, as GitHub exchanges an app's key for an installation token. A request may narrow it further.
- **Scopes are registry permissions.** A Scope names an operation or an operation group, optionally narrowed to Projects, Processes, and input fields, in the shape of ADR 0017's permission rules, so one rule engine answers every caller. Each carries the purpose the App states, shown at install. Row-level security reads the App Actor as it reads anyone ([ADR 0001](0001-data-and-history.md)), so an App sees only the Projects it was installed in.
- **What an App may do.** Tier 1 and 2a operations within its Scopes act directly. No App Actor may change access or the Organization's settings: `invite-member`, `remove-member`, `grant-role`, `revoke-role`, `delegate`, `revoke-delegation`, `update-organization-settings`, and the Installation operations are refused to every one. Any other 2b operation acts only when the installing administrator ticked it by name, recorded as the rule that decided it. Where ADR 0017's rules would draft an act, an App's call is refused in a plain sentence, since a Draft needs a person to send it, and the rule that refused it is recorded.
- **Requirements.** An App never decides a review or approval: verification refuses a Process that asks one of an App (`non-human-judgement`), and the engine refuses its judgement. It satisfies a submission or acknowledgement only where the Process names it (assignment policy `{ app: "<slug>" }`), the rule the Check Actor follows ([Case model](../case-model.md)). Otherwise it adds Evidence, and a person decides.
- **Install and approval.** An Organization administrator installs; a Member may ask one to. The page shows every Scope with its purpose, and the Projects chosen. A new version that asks for more Scopes, Projects, or outbound hosts waits for the administrator and keeps its old grants until then; one that asks for no more applies at once, as at GitHub, Stripe, and Attio.
- **Uninstalling cancels pending work, visibly.** Uninstalling or disabling an Installation ends its tokens and removes its Webhooks in one transaction, and queues a repair of every open Case it touches. Each open Assignment waiting on its App Actor closes, the history saying the App was uninstalled, and the Requirement waits on its escalation or on no one, which the Case says, as for a Party with no one invited. Each outside system waiting through that App gets one signed final message that its wait was cancelled (section 5). The confirmation counts the Cases and Webhooks that will stop; Attio's named neither, and its runs stayed "Running".

### 4. Webhooks (2026-10-11)

A Webhook delivers the events of [ADR 0003](0003-writes-sync-and-undo.md) to a URL.

- **Signed** to Standard Webhooks: a message id, a timestamp, and an HMAC-SHA256 of both and the body under the subscription's secret; a receiver refuses a timestamp too far from its clock. A secret rotates with an overlap, during which both signatures are sent.
- **Thin.** The body is the event's id, its type, the subscription's API version (its owner's pin when it was made), the time it was created, and the ids of the rows it names: subject, Project, and Case. It carries no content, `case.command_applied`'s history entry included, as ADR 0003's payload rule asks of every event. The receiver reads the current rows through `get-sync-delta` or the reads, with its own credential at its own API version, so access is checked when it reads and change modules never touch Webhooks.
- **Read as its owner.** A Webhook belongs to a Member or an App Actor and delivers only what its owner can read, row-level security deciding as for the stream.
- **Never silently undeliverable.** A failed delivery is retried with backoff over a fixed period, as Stripe does. Each attempt is in a delivery log the owner reads, and any delivery can be sent again by hand, as GitHub allows. After the last failure the Webhook is disabled and its owner gets an Assignment.
- **Destinations.** In SaaS a URL that resolves to a private or reserved address is refused, at subscription and at each delivery. In a boundary install each destination host must be on the allowed-service list, as a recorded decision.
- **REST Hooks.** `create-webhook` and `delete-webhook` are also the subscribe and unsubscribe calls of Zapier, Make, and Power Automate, so their triggers fire at once.
- **Who may subscribe.** A Webhook reaches outside the Organization, so it is tier 2b: a person's OAuth or MCP client asking for one makes a Draft under ADR 0017. An App granted `create-webhook` subscribes directly within its Projects, since the administrator's approval of that Scope and its purpose is the review a Draft would ask for.

### 5. Requests in, and systems that wait on OfRecord (2026-10-11)

- **External reference.** `start-case` takes an optional `external_ref`: the source system, its id for the request, and a link back. A second `start-case` with the same reference in the same Organization answers the Case the first started, so a retrying source cannot open two. The Case shows the reference, and the Audit package prints it.
- **A callback.** A system that pauses until OfRecord decides, as an Attio workflow or a Power Automate flow does, names a callback URL on `start-case`. OfRecord posts the final outcome there once, signed as a Webhook is, then forgets it. Interim states (returned, delegated, overdue) go as messages that do not end the wait. A callback that answers that it is gone has ended the wait there; that is recorded on the Case, not retried. The callback belongs to one Case and expires when the Case ends or at the caller's `expires_at`, whichever is first; `cancel-case-callback` ends it.
- **Every call in is verified.** Every inbound request, a Slack click, a Teams invoke, a Graph notification, a DocuSign or Granola event, or an App's call, is checked by its signature, token, or validation secret before its body is used, and otherwise refused with an audit entry.
- **Nothing OfRecord issues works as a bare URL.** A handle for waiting work is scoped to one Case Requirement and one Installation, expires with the Requirement's deadline or the Installation, and is useless without the Installation's credential. Attio's callback had none of these properties.

### 6. Approving from Teams and Slack (2026-10-11; Drafts on cards 2026-10-13)

**A chat port.** OfRecord owns a thin chat port over the registry, in `packages/ports`, with an adapter per platform that the profile selects, each using the platform's official pieces where ADR 0002's dependency doctrine allows:

- **Slack:** plain `fetch`, or `@slack/web-api` if its tree is acceptable, with OfRecord's own check of Slack's request signature (an HMAC over the timestamp and the body, within a time window, compared in constant time). The base host, `slack.com` or `slack-gov.com`, comes from the profile.
- **Teams:** Microsoft's Teams SDK client, with the cloud from the profile (commercial, GCC, GCC High, or DoD), and the incoming token checked against that cloud's signing keys, issuer, and audience.

**One core** serves every adapter:

1. **The Approval card is the emailed page's content**, from the same view model, so the two cannot drift: the Organization, the Case by its Record's name, what the Requirement asks of the person and by when, the facts, the Evidence the decision cites (each a link to OfRecord), and the Outcomes, each with the engine's confirmation sentence. Slack's message text and Teams' fallback text carry the summary and the ask, which a screen reader and a phone notification read. What model-written text a card may show is ADR 0017's rule; a card follows the emailed page.
2. **A Chat identity is connected once.** An unconnected person's first press offers to connect their account, through a short-lived link used once that signs them in to OfRecord and records the connection, as ServiceNow and Brex bind accounts. A matching email address is only ever a suggestion. Removing a Member or disabling an Actor ends their connections, as it ends their links.
3. **Clicks are retry-safe, durable jobs.** The adapter verifies the request, finds the connection, and queues a decision job keyed by the platform's interaction id and the Assignment, carrying the Outcome, the Case version the card showed as `expected_version`, and the Evidence ids it showed. Only then does it answer the platform, within its deadline. A retried click finds the same job and records nothing twice.
4. **`decide` runs under the Case lock**, as the person, on channel `teams` or `slack`, with the engine's checks at that moment: eligibility, separation of duties, sign-in, a changed Case.
5. **Every copy of the card is rewritten after the outcome.** The commit's events rewrite every stored copy for that Assignment, the decider's and everyone else's a pool asked, to a line without buttons that says who chose what, also when the decision was made on the web or by email. A refusal rewrites the card with the engine's sentence and a link to OfRecord; it is never silent.

**Never optimistic.** From the click until the server confirms, the card says the decision is being recorded, with its buttons gone. A job that cannot finish rewrites the card to say so, with a link to OfRecord. No card stays in that state, or shows an outcome the server has not recorded.

**The press is the person's own act**, as on the emailed page, so ADR 0017's tiers and Drafts do not govern it. The press may also confirm an open Draft on that Assignment, as ADR 0017 decides for the emailed page and cards; no card offers a separate Send. What an assistant or agent does through chat, such as Slack's own AI calling OfRecord's MCP endpoint or a Copilot agent in Teams, is `mcp:<client>` or `api:<client>` and follows ADR 0017.

**Who is signed in.** Where the Organization signs its people in through an Entra tenant, a Teams user of that tenant counts as signed in: Teams' token names the tenant id and the person's Entra object id, matched against the same two claims stored at sign-in (the sign-in's own subject is per application and does not match). Otherwise the connection counts as an emailed link does: it decides where the Requirement and the profile let a link decide, and where they ask for sign-in the card links to OfRecord.

**What a card decides.** An ordinary review or approval Requirement, and a submission or acknowledgement that needs no file, with the Outcomes that need no reason. These link out to OfRecord's page: Return, Reject, and any Outcome that needs a reason or a condition; Evidence to review in full or a file to add; a sign-in the Chat identity does not meet; high-assurance signing; held Checks; delegation; a waiver or an override. External Participants get no cards: they are not Members, and act from their emailed link.

**Channel and record.** The Decision's channel is `teams` or `slack`. Its history entry keeps the platform's ids (tenant or workspace, conversation, message, interaction) and how the identity was established, by the same Entra tenant or by a connection. The history names the platform, and the Audit package prints the channel and the identity basis with each Decision, as it prints `email`.

**Boundary installs.** Teams posts every click over the public internet, and Microsoft offers no private path, so a boundary install has no Approve button in Teams. Its Teams app has no bot: a personal tab, which is OfRecord's own web app loaded by the person's browser inside the agency's network, and Graph activity feed notifications, sent outbound to the agency's Graph host (`graph.microsoft.us` or `dod-graph.microsoft.us`), which open the Assignment in the tab. The decision is made on OfRecord's own page, and the settings page says why. A bot with buttons in GCC High or DoD is possible only where the agency authorizes the inbound path and registers the bot in its own Azure Government subscription; the deployment kit ships the manifest and a runbook for it.

**Slack's Marketplace terms.** SaaS ships one Marketplace app. A single-tenant install's own Slack app may be a "templatized one-off custom app", so before any agency Slack work OfRecord gets Slack's or counsel's written reading.

### 7. Connectors and Evidence sources (2026-10-11)

- **The Power Platform custom connector** is generated by the build from the OpenAPI document at a pinned API version, never by hand. An agency imports it into its tenant in GCC, GCC High, or DoD, and it connects as an Installation or a person's OAuth client. Its triggers are REST Hooks.
- **DocuSign** is an Evidence source, a port shaped like section 1's: its signed "envelope completed" event becomes Evidence, the signed document and its certificate, on a channel of its own. It never becomes a Decision.
- **Granola notes.** A person chooses a meeting's notes for a Case, and they arrive as a Document whose person's notes, AI summary, and transcript stay apart, the summary labelled as written by Granola's AI. Choosing them is that person's act. It is a document source, not a meeting or call-recording tool, so the MCP endpoint's exclusion of those stands.
- **Zapier and Make** are generated from the same definition, for SaaS only, since neither is FedRAMP authorized.

### 8. MCP (2026-10-11)

OfRecord's MCP endpoint is the gateway of [ADR 0017](0017-people-and-agents-decide.md), through which an outside agent acts as its Member ([API and MCP surface](../api-surface.md), MCP). This record adds:

- **Named toolsets** by registry group, as GitHub's server offers, so a client loads fewer tools and an administrator can allow a client only some.
- **A read-only address**: ADR 0017's reading-only mode for a channel (its section 9), connected to directly, as Linear serves `/mcp/readonly` and GitHub `--read-only`.
- **Authorization the identity provider manages**, where it supports the identity assertion grant (ID-JAG), so an administrator governs MCP clients where they govern every other app, and each person need not approve each client. [Open question 6](../../OPEN_QUESTIONS.md) settles who the authorization server is.
- **Tools follow the deployment's newest API version**, with no pin, since a model reads the tool list every session. A renamed or merged tool keeps an alias, resolved with a warning in the tool result, for as long as SaaS keeps a superseded API version (section 11). An output schema changes only as section 9 allows; a description may improve freely. Each release publishes a hash of its tool list, so a client that pins tools sees that they changed.
- **The protocol version** is negotiated as the MCP specification says; a protocol discovery call is answered with what `get-meta` answers.
- Tiers, the `assistant` field, and Drafts are never versioned (section 10): a tool whose tier rises is drafted for every client at once.

### 9. A path major for a redesign, a dated API version for the rest (2026-10-11)

- **`/api/v1` stays.** A new path major is only for a redesign of the whole API, as Stripe's `/v2` was.
- **Every release carries a dated API version.** A client names it in the header `OfRecord-Api-Version`. Every response, errors included, echoes the API version it was served at in `OfRecord-Api-Version`, and the build in `OfRecord-Release`.
- **Change within an API version line is additive only:** a new operation, an optional input field, an output field, a response header, an event type, or an enum value (section 12). Clients ignore output fields, event types, and headers they do not know.
- **Breaking is** removing or renaming anything; changing a type, a default, or a status code; making an input required or tightening its validation; changing the error shape.
- **Input is strict.** Every contract input refuses a field it does not know, with its issue at the field, which ends the silent drop the Context describes.

### 10. Breaking change: avoided, else a dated change module, and shape only (2026-10-11)

- **The first policy is to avoid breaking changes.** A change of meaning gets a new name, field, value, or operation, and the old name keeps its meaning until retired, as Stripe added PaymentIntent beside Charge.
- **An unavoidable breaking change ships as a change module**, rarely, dated with the release that makes it, and never as a new path major. A module converts a response from the current shape back to the older one, and an older request forward. It is registry data beside the contracts it affects: its date, a title and plain reason for the changelog, the operations and events it affects, and its two conversions. OpenAPI per API version, the client types, and the changelog are generated from the registry and the modules.
- **Handlers see and produce only the current shape.** At the router's edge an older request is converted forward, and the response back through each module dated after the caller's API version, newest first.
- **Versions change shape, never meaning or rules.** Engine rules, authorization and row-level security, safety tiers and every rule of ADR 0017, Drafts included, and audit fields never vary by API version. A module that would need a side effect, or a different answer from the engine, is refused in review: that change needs a new name.
- **Tests.** Each pull request diffs the registry's OpenAPI against the snapshot committed for each served API version: a breaking difference fails unless a change module at an unreleased date declares it, and a new operation, field, or enum value without the API version it arrives in fails. Each module's round-trip test validates its output fixtures converted back against the older shape, and older inputs converted forward against the current one. A strict-input test covers every contract.

### 11. The pin, and no silent move (2026-10-11)

- **Pinned per credential, when it is made.** An API token records the deployment's newest API version when made, an OAuth client when added to the Organization's list, and an Installation when installed: the API version its App's manifest names, which the deployment must serve. A request without the header is served at its credential's API version; the header overrides it for one request. Moving a pin forward is its owner's explicit change, recorded in the audit log. The web app ships with its server and always sends the server's newest API version.
- **A request is never silently moved.** It is served at exactly the API version it named or its credential holds, or it fails: one newer than the deployment knows, or a date that is not an API version, answers `unsupported_api_version`, and one no longer served answers `api_version_retired`. Each message names the API versions served, so a client built against newer SaaS learns at once that it reached an older deployment.
- **Retirement.** SaaS keeps an API version for a fixed period after its successor, the next API version with a breaking change. Until then a deprecated operation or field answers `Deprecation`, `Sunset`, and `Link` headers, and its use is counted per credential for the Organization's administrators. An agency's deployment never drops an API version on its own; its oldest moves only when the agency upgrades.
- **The events stream** the web app reads keeps its envelope for the life of `/api/v1`, and `get-sync-delta` answers rows at the caller's API version like any read.

### 12. Enums are open (2026-10-11)

Every enum, error and refusal codes and event types included, is documented as open: a client handles a value it does not know, an unknown code by its `message`. Each value carries the API version it arrived in. A client pinned before a value existed receives a reserved value in its place, never the nearest old one, so it is told honestly that this is a state it does not know, as Microsoft Graph's evolvable enums do. The reserved value is in every enum before the first public API version, since adding it later would itself break clients. The server stays strict about what it stores: a stored value outside an enum's list fails the read as a bug.

### 13. Discovery, and Apps that declare what they need (2026-10-11)

- **`get-meta` (`GET /api/v1/meta`)** tells any signed-in caller what the deployment serves: `release`; `api_versions`, each with whether it carries a breaking change, the newest, and the oldest; `operations`, each with the API version it arrived in and any deprecation; `features`, what the deployment and the caller's Organization offer that no API version expresses, such as a model adapter, inbound mail, Webhooks, and `mcp_tier4_enabled`; and `toolsets`.
- **Apps declare what they require.** An App's manifest, and later its bundle (section 14), names its API version and the operations and features it cannot work without. Installing it on a deployment that lacks one is refused with a plain sentence naming what is missing, so an App built against SaaS either installs and works on an older agency deployment or is refused before anything runs. A client may check one need at runtime from the same answer.

### 14. The private app platform, later (2026-10-11)

When the earlier layers show demand, partners and customers may build apps that run inside OfRecord's screens, each a **signed declarative bundle**:

- **A manifest** names the app, its publisher, its version, its Scopes with their purposes, the places it appears, each outbound host with a purpose, and its API version and needs (section 13).
- **Its UI is drawn only through `@ofrecord/ui`**, by remote rendering, as Stripe and Shopify do: the app's code runs in a worker or an isolated frame with no access to the page, describes its screen as data, and OfRecord draws it with its own components. The code holds no credential; its calls are registry operations made with the viewer's session. Accessibility is then OfRecord's guarantee, not each partner's.
- **Its logic** runs on the developer's backend, called with signed requests, in SaaS only; or as WebAssembly functions OfRecord runs, deterministic, with no network and fixed budgets for instructions, memory, input, and output, as Shopify Functions run, in every shape.
- **A private app is approved by the Organization's own administrator** (owner, 2026-10-11), as Stripe's and Shopify's custom apps are: each version, with its Scopes, purposes, Projects, and outbound hosts shown, a version that asks for more waiting for that approval (section 3). OfRecord does not review it.
- **OfRecord reviews only apps listed publicly in the directory**, every version, before install: Scopes against purposes, declared hosts, bundle size, an accessibility pass, and no model-written text into the record without a person.
- **Every bundle is signed** by its publisher, and a listed one also by OfRecord after review. An install checks the signatures; a bundle changed after signing does not install.
- **A kill list** of versions, private apps' included, is checked on a timer in SaaS and shipped with each release for boundaries; a listed version stops at once everywhere.
- **The same limits bind every app:** UI only through `@ofrecord/ui`, no access to the page, and the App Actor's limits of section 3. An administrator's approval grants Scopes; it never lifts these.
- **Boundary installs import bundles as files**, verified by signature, through the agency's change process, as they import the offline entitlement file. No vendor-hosted service is added.

The first targets are a panel on the Case and an action that opens a dialog OfRecord draws. Private apps come first; WebAssembly functions and a public directory follow. **Never** partner code with access to the page, its data, or a viewer's session, as Obsidian's plugins have. A sandbox can be escaped, as Figma's first one was within months; remote rendering removes what a sandbox would have to guard.

### 15. Build order (2026-10-11)

The integration layers, in order; the [Roadmap](../roadmap.md) places each in its phase.

1. The App Actor, Apps, Installations, Scopes as rules, and visible uninstalling, with the first MCP release.
2. Signed Webhooks with retries and the delivery log, REST Hooks, `external_ref` and the callback on `start-case`, and inbound verification.
3. MCP as ADR 0017 decides it, with section 8's additions.
4. Teams: the chat port and core, the bot with Universal Actions, commercial and GCC registration, then Azure Government, and the tab with Graph notifications for boundary installs. The owner moved it from Phase 4 to Phase 2 (2026-10-11).
5. Slack, one more adapter on the same port and core, right after Teams in Phase 2 (owner, 2026-10-11).
6. The Power Platform connector, with an import guide for GCC, GCC High, and DoD, late in Phase 2.
7. DocuSign and Granola notes as Evidence, in Phase 3 or when a customer asks.
8. Zapier and Make, SaaS only, when a SaaS customer asks.
9. The private app platform; then WebAssembly functions and a public directory.

ADR 0017's rules layer and the workspace's first slice come first in Phase 2, which pushes Teams, Slack, and the connector later.

**API versioning is built first, before the public API ships**, in this order:

1. Strict input (section 9), a defect fixed whatever else is built.
2. The header and its echo, with the first API version named, unknown dates refused, and the pin recorded on each credential as it is made.
3. `since` markers on contracts, fields, and enum values. Every existing one defaults to the first public API version, and a test holds that none is missing.
4. Open enums with the reserved value, and the tolerance rules in [API and MCP surface](../api-surface.md).
5. `get-meta`.
6. The breaking-change check in CI.

The pin exists from the start, so no retrofit ever invents an API version for the time before versioning. The change-module engine (the modules, the conversions at the router's edge, OpenAPI per API version, round-trip tests, and the generated changelog) waits for the first real breaking change. GitHub built its version support years before its first breaking version.

With the App platform come manifests declaring their needs, the refusal at install, and the deployment kit's upgrade check. That check lists every credential that recently used an API version below the new oldest.

### 16. Left open (2026-10-11; the bulk registry read 2026-10-10)

- **The WebAssembly runtime and the remote-rendering library**, imported or built: decided when the app platform is built, under ADR 0002's dependency doctrine.
- **App platform pricing**: whether apps are a plan feature, and any share of partner revenue, under the rule that a plan never gates the record. The owner settles it before a public directory.
- **Power Platform connector certification**, which lists a connector in Microsoft's catalogue but adds Microsoft's review to every release: decided when a government customer needs it.
- **SDKs**: whether to publish generated SDKs; their version numbers would stay separate from API versions.
- **MCP pins**: whether a scripted MCP client that reads output schemas may pin an API version. Settled by the first real MCP integrations.
- **Calls between deployments**: Shares and monitoring edges may one day link a SaaS Organization to an agency's deployment, needing discovery and declared needs both ways.
- **The features list**: who owns what `features` lists, kept short and stable, since it is a contract.
- **Vercel's Chat SDK**: revisited if its Teams buttons, retries, and government clouds are fixed, or wrapped behind the chat port as one adapter for consumer channels in SaaS.
- **One bulk registry read per deployment**, in place of a lookup per Party: when per-Party calls near a key's limit.

## Alternatives considered

Each was rejected.

- **Automations (Phase 3), the home for "start a Case on an event"**: one event and one effect need no rule language, so a setting comes first and becomes the first Automation.
- **A registry's webhook**: the registries offer none, and a push would need the same compare-and-write.
- **Polling a registry in the web client**: product principle 2, nothing silently overdue, is the server's duty; the client may contact no other origin; a boundary could not run it.
- **Read-through external objects**, as Salesforce Connect and SAP remote tables read another system at query time: evaluation would call a service outside the process, against [ADR 0002](0002-architecture.md), section 3, and the stored results the Audit package prints.
- **Starting a Case on the registry's channel**: it would credit the FAC with a Case it never named, and the history would say the System started it from the FAC, where no filing exists.
- **Vercel's Chat SDK as the chat layer now**: it draws two card formats, the cheap part, and lacks what a record needs: replacement cards and per-person views, retry-safe clicks, durable work after the reply, and government clouds. Its Teams adapter brings the largest dependency tree in the API.
- **Each platform's SDK alone, with no port**: the card, the connection, retry safety, and the rewrite of every copy would be written twice and drift apart.
- **A chat card that only drafts, sent from the web app**: Teams would become a notification channel, failing "meet users where they are". A button OfRecord drew, pressed by a connected person under the engine's checks and the profile's sign-in rule, is the emailed page in another wrapper.
- **Apps act only as people**: every outside system would need a person's token, its acts would read as that person's, and they would end when that person leaves. GitHub, Linear, and Microsoft give apps their own identity.
- **An App decides where its Scopes allow**: a review or approval is never an outside system's act; a Process naming an App on a submission or acknowledgement is the one opening, as for Checks.
- **Zapier or Make as the base**: neither can reach a government buyer without FedRAMP authorization.
- **A vendor-hosted runtime for partner code**, as Attio's and Slack's: it cannot run in a boundary, and the leaders are retreating from it.
- **Partner UI in frames running the partner's own HTML**: accessibility and the look would become each partner's to keep. A frame is only the container for remote rendering.
- **Callback URLs as bearer capabilities**, as Attio's: an unauthenticated, never-expiring URL, and waits that outlive the app.
- **A path major only, `/api/v2` beside `/api/v1`** (the rule before 2026-10-11): nearly free until the first break; then two whole surfaces live for years, every integration at every agency is rewritten and authorized again at once, and an old server is still blind to a new client.
- **Stripe's model alone, an API version pinned per Organization**: one administrator's upgrade would change every integration's shape at once, on an agency's deployment every integration in the boundary, and Stripe itself advises pinning in code. It does nothing for an old server, and "never retire" is a cost a small team should not take on.
- **No versions, deprecations only**, as GraphQL APIs and Linear do: an integration's meaning would change on OfRecord's date, not when the agency authorizes it again.
- **Kubernetes' versioned resources**: built for many teams evolving resources apart. Its best ideas, one current shape with generated conversions, and discovery, are taken without versioning each resource.
- **Moving an expired API version's requests forward with a warning**, as Shopify does: a silent change of shape, the failure an audit product must not have.
- **Sending a new enum value to every client**: a strict generated client fails, and a lax one may branch wrongly. **Treating every new value as breaking**: every new Requirement status would wait for a breaking release.
- **Webhooks carrying content at the subscription's API version**: every change module would also convert events, and upgrading a subscription would need Stripe's two-endpoint routine.

## Consequences

- The System's row in [Tenancy and authorization](../tenancy-and-authorization.md) covers setting a registry's Facts and starting a Case, and `start-case` admits the System for a Project that watches single audits. Values a start set read as the System's, on channel `system`, and the FAC's later values beside them as set from the FAC. Evidence from a registry waits for `reference` Evidence; until then each Attribute value's channel says where it came from.
- The data model gains, as each layer is built, each with `organization_id`, a row-level policy, and its test: `apps`, `installations`, the App Actor kind, `chat_identities` (platform, tenant or workspace, platform user, Actor, how established, revocation), the stored copies of each card, `webhooks` and `webhook_deliveries`, Case callbacks, and `external_ref` on Cases. API tokens, OAuth clients, and Installations each gain a pinned API version.
- [Process definition](../process-definition.md) has the assignment policy `{ app }`, for submission and acknowledgement only, under `non-human-judgement`.
- The ports gain a chat port with a contract suite every adapter runs: signed fixtures in, typed interactions out; a card in, a payload the platform's schema accepts. The profile gains a chat adapter per platform and the Microsoft cloud; each host per cloud joins the allowed-service list as a recorded decision; each runtime import (`@slack/web-api`, the Teams SDK client, a token-checking library) is recorded in `DECISIONS.md` with its reason.
- [Security](../security.md) gains a row as each layer is built: an App decides a review or approval; a forged chat click; a replayed click; a Webhook to a private address; an unsigned inbound event; a partner bundle reaching the page.
- The deployment kit gains the per-install Teams package: the manifest, the Azure Government bot registration runbook, and the setup policy.
- The registry gains `since` on contracts, fields, and enum values, an alias list on contracts, deprecation data, and later the change modules, which REST, OpenAPI, MCP, and the client types all read. `errorCodes` gains `unsupported_api_version` and `api_version_retired`. `apps/api/openapi.json` becomes one committed snapshot per API version, and the breaking-change check joins CI's enforcement scripts.
- A breaking change costs a module and its round-trip tests, kept while SaaS serves the older API version and while an agency runs the release that has it. That cost is why avoiding breaking changes is the first policy.
