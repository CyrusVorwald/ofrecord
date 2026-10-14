# ADR 0018: Integrations and the extension platform

**Status:** Accepted, 2026-10-11. The owner made the decisions below on 2026-10-11; this record writes them down with the mechanisms they need. Amends [ADR 0017](0017-assistant-acts-through-mcp-drafts-what-is-sensitive.md) on one point: a person pressing a button OfRecord drew on a Teams or Slack card acts in their own right, as on the emailed page, on channel `teams` or `slack`; that press is not an assistant act or an MCP act, and ADR 0017's Drafts do not apply to it. Moves Teams from Phase 4 to Phase 2, with Slack right after it ([Roadmap](../roadmap.md)). Revised the same day on the owner's review: Slack in Phase 2, and private apps approved by the Organization's own administrator rather than reviewed by OfRecord (section 7). Every other part of ADR 0017 stands. Amended on building layer 4 (Wave 4, slice A; `DECISIONS.md`, Approving from Teams, as built): inside the Teams adapter, the Teams SDK's Adaptive Card package (`@microsoft/teams.cards`) and `jose` for the token check, with the Bot Connector's REST calls through `boundedFetch`, rather than the SDK's API client, whose tree would double the API's; an unverified post is refused with 401 and a process log line, since nothing in it can name an Organization to audit under; a Connect button carries a sealed one-time token rather than a stored row, since no Organization is known before sign-in; each person asked gets their own copy of a card in their own conversation, so no copy needs `refresh.userIds`; and the boundary's tab with Graph notifications is the next step, a boundary profile meanwhile refusing `teams` unless the agency authorized the inbound path. API versioning, left open in section 9, is decided by [ADR 0019](0019-api-versioning.md), which also narrows the webhook body of section 3 to the event's id, type, API version, created time, and the ids of the rows it names.

## Context

The owner decided that OfRecord meets approvers where they are: Microsoft Teams first, then Slack. Other systems should be able to send requests in, hear decisions back, and supply Evidence, and partners should one day be able to extend the product. Four things are not in question. One registry serves every surface, and no route exists outside it. Decisions are commands under the Case lock and are never optimistic (principle 4). A review or approval is a person's act. Boundary installs, OfRecord inside an agency's own authorized cloud, make no outbound call the profile does not list, and accept no inbound path the agency has not authorized.

Some terms used here, in plain words:

- **GCC** (Government Community Cloud) is government Microsoft 365 on commercial Azure. **GCC High** is a separate US government Microsoft 365 on Azure Government, at Defense Department Impact Level 4. **DoD** is the Defense Department's own Microsoft 365, at Impact Level 5. **Entra ID** is Microsoft's identity service; a tenant is one organization's directory in it.
- An **Adaptive Card** is Microsoft's card format, a JSON document Teams draws. **Universal Actions** is its newer button model: Teams posts the click to the app, which answers with a replacement card, and each person can see their own version of it. **Block Kit** is Slack's card format.
- **Microsoft Graph** is Microsoft 365's API. A Graph **activity feed notification** is a line in a person's Teams activity feed that opens a page.
- A **Power Platform custom connector** is an OpenAPI file that lets Power Automate, Microsoft's automation tool, call an API. An agency imports one into its own tenant; Microsoft runs it there, in every government cloud. Power Automate is authorized at FedRAMP High, the federal security baseline for high-impact systems. Zapier and Make are not FedRAMP authorized.
- **Standard Webhooks** is a published scheme for signing webhooks: an HMAC, a keyed hash, over the message id, a timestamp, and the body. **REST Hooks** are a pair of API calls an automation tool makes to subscribe a URL to events and later remove it, so it hears of events at once instead of asking every few minutes.
- **WebAssembly** is a portable binary code a host can run with no access to anything it is not given, counting the instructions it uses. **Remote rendering** means partner code describes its screen as data, and the host draws it with the host's own components, so the partner's code never touches the page.

Evidence, outside the repository:

- `~/dev/research/platforms/chat-surfaces.md` and `~/dev/research/platforms/chat/` (2026-10-11): `vercel-chat-sdk.md` (Vercel's Chat SDK 4.41.1 read from source at commit `14c812e`, https://github.com/vercel/chat: its Teams buttons are the older `Action.Submit` only; open issue #731 answers a click with an empty reply, so Teams retries and the act runs twice; clicks are not de-duplicated; work after the reply is held in memory; there is no government cloud setting), `teams-platform-and-gov.md` (Teams posts every click to the bot over public HTTPS within about 5 seconds, and turning off public access "will unconfigure the Teams channels", https://learn.microsoft.com/en-us/azure/bot-service/dl-network-isolation-how-to; bots in GCC High and DoD are registered in Azure Government, https://learn.microsoft.com/en-us/azure/bot-service/how-to-deploy-gov-cloud-high; activity feed notifications through Graph, https://learn.microsoft.com/en-us/graph/teams-send-activityfeednotifications), `approval-vendors.md` (ServiceNow, Salesforce, Workday, Ramp, Brex, Okta and others keep their own system as the record and the card as a copy; every one but ServiceNow turned chat off in its government cloud), `slack-platform-deltas.md` (since 29 May 2025 Slack's terms make the Marketplace "the only appropriate channel for commercially distributing apps", "templatized one-off 'custom' apps" included, https://docs.slack.dev/changelog/2025/10/13/api-terms-update and https://docs.slack.dev/slack-marketplace/slack-marketplace-app-guidelines-and-requirements; GovSlack at `slack-gov.com`), and `other-surfaces.md`.
- `~/dev/research/platforms/app-platforms.md` and `~/dev/research/platforms/apps/` (2026-10-11): fourteen platforms. GitHub Apps' own identity and fine-grained permissions, re-approval when an app asks for more (`github.md`); Linear's `actor=app` (`linear.md`); Stripe's purpose per permission, account-pinned API versions, thin events, and remote-rendered UI extensions that hold no credential (`stripe.md`, https://docs.stripe.com/stripe-apps/how-ui-extensions-work, https://docs.stripe.com/api/versioning); Shopify's Remote DOM and its Functions, deterministic WebAssembly with no network and fixed budgets (`shopify.md`, https://github.com/Shopify/remote-dom, https://shopify.dev/docs/api/functions/latest); Figma's first plugin sandbox escaped within months (`figma.md`, https://www.figma.com/blog/an-update-on-plugin-security/); Obsidian's plugins with full page access, protected only by a trust prompt and a kill list (`obsidian.md`, https://help.obsidian.md/plugin-security); Power Platform custom connectors and certification (`microsoft.md`, https://learn.microsoft.com/en-us/connectors/custom-connectors/submit-certification); Zapier and Make, absent from the FedRAMP Marketplace data (`zapier-make.md`, https://raw.githubusercontent.com/GSA/marketplace-fedramp-gov-data/main/data.json); MCP and enterprise-managed authorization (`mcp-openai-apps.md`).
- `~/dev/research/takeaways/ofrecord.md`, "Ranked": item 1 (approve from Teams and Slack, with the emailed page's rules), item 2 (people outside the Organization act from a link), item 3 (nothing is silently undeliverable); adjacent capabilities 1 (the approvals hub: requests in, decisions out), 3 (outside systems satisfy Requirements), 14 (an extension platform, never Obsidian's model), and 16 (chat unfurls and channels).
- The Attio App SDK, built and run live: `~/dev/research/attio/areas/x4-app-sdk-platform.md`, `~/dev/research/attio/flows/sdk-workflow-wait-for-callback.md`, `~/dev/research/attio/flows/sdk-uninstall.md`, and the other `sdk-*` flows. Attio's waiting workflow block pauses a run until something posts to its callback URL. Three gaps showed live: the callback is not authenticated, so the app's own handler is the only check; the URL works once and never expires; and uninstalling the app left a waiting run "Running" forever, its callback answering "App not installed", while the uninstall warning named neither.
- In this repository: ADRs [0006](0006-ports-and-adapters-deployment-profiles.md), [0007](0007-dependency-doctrine.md), [0009](0009-model-gateway.md), [0011](0011-public-registries.md), [0012](0012-events-are-the-replication-log.md), [0016](0016-inbox-personal-notification-state.md), and [0017](0017-assistant-acts-through-mcp-drafts-what-is-sensitive.md); [API and MCP surface](../api-surface.md), [Deployment profiles](../deployment-profiles.md), [Security](../security.md), [Roadmap](../roadmap.md), and the [External Participants plan](../external-participants-plan.md).

## Decision

### 1. Who an extension acts as

Every caller from outside acts in one of three ways, and the record names which.

| Kind | Credential | Actor in the record | Channel | What it may do |
|---|---|---|---|---|
| **As a person**: an OAuth client or an MCP client | The person's token, from the Organization's list of clients | The person | `api:<client>`, `mcp:<client>` | ADR 0017 unchanged: tier 1 and 2a act, 2b and tier 3 are drafted, tier 4 is only a Draft the person sends from OfRecord |
| **As itself**: an App | Its Installation's credential | The App's own App Actor | `app:<slug>` | Section 2: within its scopes; never a review or approval; a submission or acknowledgement only where a Process names it |
| **A first-party surface**: Teams, Slack, email | The person, through a connected chat identity or an emailed link | The person | `teams`, `slack`, `email` | Section 5: the person's own decision, as on the emailed page |

This keeps the security row "Non-human Actor decides a review or approval" true by construction, and follows GitHub Apps, Linear's `actor=app`, and Microsoft's line between application and delegated permissions.

### 2. Apps, App Actors, and Installations

**An App** is an integration registered with OfRecord under a slug and a name: a connector OfRecord ships, a customer's own system, or, later, a partner's bundle (section 7). **An Installation** is one App installed in one Organization: the Projects chosen at install, the scopes granted, who approved them, and its credential. Each Installation has one **App Actor**, a kind beside the System and the Check Actor, named as the App is ("Ledger Sync"), so history reads "Ledger Sync added Signed quote." and the Audit package prints the App's name and channel.

- **Credential.** The Installation holds a client secret, stored as its hash, which it exchanges for an access token valid one hour, as GitHub exchanges an app's key for an installation token. The token is scoped to the Installation's Projects and scopes, and a request may narrow it further.
- **Scopes are registry permissions.** A scope names a registry operation or an operation group, optionally narrowed to Projects, Processes, and input fields, in exactly the shape of ADR 0017's rules, so one rule engine answers every caller. Each scope carries the purpose the App states for it, shown at install ("Read cases in Purchasing, to show their status in Ledger Sync."). Row-level security reads the App Actor as it reads anyone: an App sees only the Projects it was installed in.
- **What an App may do.** Tier 1 and 2a operations within its scopes act directly. An App may never change access or the Organization's settings: `invite-member`, `remove-member`, `grant-role`, `revoke-role`, `delegate`, `revoke-delegation`, `update-organization-settings`, and the Installation operations themselves are refused to every App Actor. Any other 2b operation acts only when the installing administrator ticked that operation by name, recorded as the rule that decided it. A Draft needs a person to send it, so where ADR 0017's rules would draft an act, an App's call is refused, "Ledger Sync cannot do that here. A person can.", and the rule that refused it is recorded.
- **Requirements.** An App never decides a review or approval: verification refuses a Process that asks one of an App (`non-human-judgement`), and the engine refuses a judgement from it as from any Actor that is not a person. It may satisfy a submission or acknowledgement Requirement **only where the Process names it** (assignment policy `{ app: "<slug>" }`), the same rule the Check Actor follows. Everywhere else it adds Evidence, and a person decides.
- **Install and approval.** An Organization administrator installs; a Member may ask one to. The page shows every scope with its purpose and the Projects chosen. A new version of an App that asks for more scopes, Projects, or outbound hosts waits for the administrator's approval and keeps its old grants until then; a version that asks for no more applies at once. GitHub, Stripe, and Attio work this way.
- **Uninstalling cancels pending work, visibly.** Uninstalling, or disabling an Installation, ends its tokens and removes its webhooks in the same transaction, and queues a repair of every open Case it touches: each open Assignment that waits on its App Actor closes as cancelled, the history saying "Ledger Sync was uninstalled, so it no longer works on Vendor check.", and the Requirement waits on its escalation or on no one, which the Case says, as it says for a Party with no one invited. Each outside system that was waiting on OfRecord through that App is told once, by a signed final message whose outcome is `cancelled`. The confirmation lists what will stop: "Uninstalling Ledger Sync stops 3 cases waiting on it and 2 webhooks." Attio's warning named neither its workflows nor its waiting runs, and its runs stayed "Running".

### 3. Events out and requests in

**Webhooks.** A webhook delivers the change feed's events (ADR 0012) to a URL.

- **Signed** to Standard Webhooks: each delivery carries a message id, a timestamp, and an HMAC-SHA256 of both and the body under the subscription's secret; a receiver refuses a timestamp more than five minutes from its clock. A secret is rotated with an overlap, during which both signatures are sent.
- **Thin.** A payload is the event as the stream sends it, naming rows and never carrying their content (ADR 0012's payload rule); the receiver reads the rows through `get-sync-delta` or the read operations with its own credential, so access is checked when it reads. Payloads are not versioned with the API, since they hold ids.
- **Read as its owner.** A webhook belongs to a Member or an App Actor and delivers only the events its owner can read, row-level security deciding as it does for the stream.
- **Retried for three days** with backoff, as Stripe does. Each attempt is in a delivery log the owner reads, and any delivery can be sent again by hand, as GitHub allows. After the last failure the webhook is disabled and its owner gets an Assignment, as [API and MCP surface](../api-surface.md), Events, already says, so nothing is silently undeliverable (Ranked item 3).
- **Destinations.** In SaaS a URL that resolves to a private or reserved address is refused, at subscription and at each delivery. In a boundary install each destination host must be on the profile's allowed-service list, a recorded decision.
- **REST Hooks.** `create-webhook` and `delete-webhook` are also the subscribe and unsubscribe calls Zapier, Make, and Power Automate make, so their triggers fire at once.
- **Who may subscribe.** A webhook reaches outside the Organization, so it is 2b: a person's OAuth or MCP client asking for one makes a Draft, as ADR 0017 says. An App granted `create-webhook` at install subscribes directly within its Projects, since the administrator's approval of that scope, with its purpose, is the review a Draft would ask for.

**Requests in.** `start-case` takes an optional `external_ref`: the source system, its id for the request, and a link back. A second `start-case` with the same reference in the same Organization answers the Case the first one started, so a source system that retries cannot open two. The Case shows the reference and its link, and the Audit package prints it.

**Waiting on OfRecord.** A system that pauses until OfRecord decides, as an Attio workflow or a Power Automate flow does, names a callback URL on `start-case`. OfRecord posts the final outcome there once, signed as a webhook is, then forgets the URL. It posts interim states (returned, delegated, overdue) as `pending` messages, which do not end the wait. A 404 or 410 from the callback means the wait already ended there, and is recorded on the Case, not retried. The callback belongs to that one Case, expires when the Case ends or at the `expires_at` the caller set, whichever is first, and `cancel-case-callback` ends it.

**Every call into OfRecord is verified.** Every inbound request from outside, a Slack click, a Teams invoke, a Graph notification, a DocuSign event, a Granola event, an App's call, is checked by its signature, token, or validation secret before its body is used, and refused with 401 and an audit entry otherwise. Nothing OfRecord issues works as a bare URL: a handle it gives an outside system for waiting work is scoped to one Case Requirement and one Installation, expires with the Requirement's deadline or the Installation, and is useless without the Installation's credential. Attio's callback had none of these properties.

### 4. MCP

OfRecord's MCP endpoint is as ADR 0017 and [API and MCP surface](../api-surface.md), MCP, describe it, with three additions:

- **Named toolsets.** A client may ask for a subset of tools by registry group (`cases`, `evidence`, `records`, and so on), as GitHub's server offers toolsets, so a client loads fewer tools and an administrator can allow a client only some.
- **A read-only mode** as its own address, ADR 0017's `read_only` mode made something a client can connect to directly, as Linear serves `/mcp/readonly` and GitHub `--read-only`.
- **Authorization the identity provider manages**, where the Organization's identity provider supports it: the provider grants a client access for its people (the identity assertion grant, ID-JAG), so an administrator governs MCP clients where they govern every other app, and each person need not approve each client. [Open question 6](../../OPEN_QUESTIONS.md) still settles who the authorization server is.

Each release publishes a hash of its tool list, so a client that pins tools can see that they changed.

### 5. Approving from Teams and Slack

**The architecture.** OfRecord owns a thin chat port over the registry, in `packages/ports`, with an adapter per platform selected by the profile (ADR 0006). Inside each adapter OfRecord uses the platform's own official pieces where ADR 0007 allows:

- **Slack:** plain `fetch`, or `@slack/web-api` if its tree is acceptable, with OfRecord's own check of Slack's request signature (an HMAC over the timestamp and the body, five-minute window, constant-time comparison). The base host, `slack.com` or `slack-gov.com`, comes from the profile.
- **Teams:** Microsoft's Teams SDK client, with the cloud passed from the profile: commercial, GCC, GCC High, or DoD. The incoming token is checked against that cloud's signing keys, issuer, and audience.

**The shared core**, written once and used by every adapter:

1. **The approval card is the emailed page's content.** The Organization, the Case by its Record's name, what the Requirement asks of "you" and by when, the facts, the Evidence the decision cites (each a link to OfRecord), and the Outcomes, each with the engine's confirmation sentence beside it ("Approve satisfies Approval. Waiting on Rowan Reviewer for Legal review."). It is built from the same view model as the emailed page, so the two cannot drift. Slack's message text and Teams' fallback text carry the summary and the ask, which is what a screen reader and a phone notification read. No card carries text a model wrote (ADR 0017, section 4).
2. **A chat identity is connected once.** The first time an unconnected person presses a button, the card offers "Connect your Teams account" (or Slack account), a link valid for minutes and used once, that signs them in to OfRecord and records the connection; ServiceNow and Brex bind accounts this way. A matching email address is only ever a suggestion, never a connection. Removing a Member or disabling an Actor ends their connections, as it ends their links.
3. **Clicks are retry-safe, durable jobs.** The adapter verifies the request, finds the connection, and queues a decision job keyed by the platform's interaction id and the Assignment, carrying the Outcome, the Case version the card showed as `expected_version`, and the Evidence ids it showed. Only then does it answer the platform, inside Slack's 3 seconds or Teams' 5. A retried click finds the same job and records nothing twice.
4. **`decide` runs under the Case lock.** The worker calls `decide` through the registry as the person, on channel `teams` or `slack`, with the engine's checks at that moment: eligibility, separation of duties, sign-in, a changed Case.
5. **Every copy of the card is rewritten after the outcome.** The events of the commit update every stored copy of the card for that Assignment, the decider's and those of everyone else a pool asked, to a line without buttons: "You chose Approve on 11 October 2026." or "Rowan Reviewer chose Approve." The same happens when the decision was made on the web or by email. A refusal rewrites the card with the engine's sentence and "Open in OfRecord"; it is never silent.

**Never optimistic.** From the click until the server confirms, the card reads "Recording your decision…" with its buttons gone. A job that cannot finish rewrites the card to "OfRecord could not record your decision. Open in OfRecord." No card ever stays "Recording" or shows an outcome the server has not recorded.

**Who is signed in.** When the Organization signs its people in to OfRecord through an Entra tenant, a Teams user of that same tenant counts as signed in: Teams' token names the tenant id and the person's Entra object id, which OfRecord matches against the same two claims stored at sign-in (the sign-in's own subject is per application and does not match). Otherwise the person connects once, and the connection counts as an emailed link does: it may decide where the Requirement and the profile let a link decide, and where they ask for sign-in the card links to OfRecord.

**What a card decides, and what links out.**

- A card may decide an ordinary review or approval Requirement, and a submission or acknowledgement that needs no file, with the Outcomes that need no reason.
- These link out to OfRecord's own page: Return and Reject, and any Outcome that needs a reason or a condition; anything that needs Evidence reviewed in full or a file added; a Requirement or profile that asks for sign-in the chat identity does not meet; high-assurance signing; held Checks; delegation; a waiver or an override.
- External Participants get no cards. They are not Members and act from their emailed link.

**Channel and record.** The Decision's channel is `teams` or `slack`; its history entry's detail keeps the platform's ids (tenant or workspace, conversation, message, interaction) and how the identity was established, `entra_same_tenant` or `connected`. History reads "Rowan Reviewer chose Approve on Approval in Teams.", and the Audit package prints the channel and the identity basis with each Decision, as it prints `email`.

**The amendment to ADR 0017.** A person pressing a button that OfRecord drew acts in their own right, as on the emailed page, so ADR 0017's tiers and Drafts do not apply to that press. Anything an assistant or an agent does through chat, such as Slack's own AI calling OfRecord's MCP endpoint or a Copilot agent in Teams, is `mcp:<client>` or `api:<client>` and follows ADR 0017; no card offers Send on a Draft.

**Boundary installs.** Teams posts every click to the app over the public internet, and Microsoft offers no private path. A boundary install therefore has **no Approve button in Teams.** It has a Teams app with no bot: a personal tab, OfRecord's own web app loaded by the person's browser inside the agency's network, and Graph activity feed notifications, sent outbound to the agency's Graph host (`graph.microsoft.us` or `dod-graph.microsoft.us`), which open the Assignment in the tab. The decision is made on OfRecord's own page. The settings page says so plainly: "Teams cannot reach this deployment, so approvals open in OfRecord inside Teams." A bot with buttons in GCC High or DoD is possible only where the agency authorizes the inbound path and registers the bot in its own Azure Government subscription; OfRecord ships the manifest and a runbook for it in the deployment kit.

**Slack Marketplace terms.** Slack's terms make its Marketplace the only channel for commercial apps, "templatized one-off custom apps" included. A single-tenant install that wants its own Slack app may be one. Before any agency Slack work, OfRecord gets Slack's or counsel's written reading. SaaS ships one Marketplace app.

**Not Vercel's Chat SDK, for now.** Its Teams adapter offers only the older buttons, so no replacement card and no per-person view; issue #731 retries every click; and it has no government cloud setting. Revisit it if those are fixed, or wrap it behind the port as one adapter for consumer channels in SaaS later.

### 6. Connectors and Evidence sources

- **Power Platform custom connector.** Generated from the OpenAPI document by the build, never written by hand. An agency imports it into its own tenant in GCC, GCC High, or DoD, where Microsoft runs it, connecting as an Installation or as a person's OAuth client. Its triggers are REST Hooks.
- **Slack** follows Teams in Phase 2, one more adapter on the same port and core (section 5).
- **DocuSign** as an Evidence source, a port shaped like ADR 0011's registries: DocuSign's signed "envelope completed" event becomes Evidence, the signed document and its certificate, on channel `docusign`. It never becomes a Decision.
- **Granola notes as Evidence.** A person chooses a meeting's notes for a Case; they arrive as a Document whose person's notes, AI summary, and transcript stay apart, the summary labelled as written by Granola's AI. Choosing them is that person's act. This is a document source a person uses, not a meeting or call-recording tool, so the MCP endpoint's exclusion of those stands.
- **Zapier and Make,** generated from the same definition, for SaaS Organizations only, since neither is FedRAMP authorized. No boundary profile lists them.

### 7. The private app platform, later

When the earlier layers show demand, partners and customers may build apps that run inside OfRecord's screens. An app is a **signed declarative bundle**:

- **A manifest** names the app, its publisher, its version, its scopes with their purposes, the places it appears, and each outbound host with a purpose.
- **Its UI is drawn only through `@ofrecord/ui`**, as Stripe and Shopify render remotely: the app's code runs in a worker or an isolated frame with no access to the page, sends a description of its screen as data, and OfRecord draws it with its own components. The app's code holds no credential; its calls are registry operations made with the viewer's session. Accessibility is then OfRecord's guarantee, not each partner's.
- **Its logic** runs on the developer's own backend, called with signed requests, in SaaS only; or as WebAssembly functions OfRecord runs, deterministic, with no network and fixed budgets for instructions, memory, input, and output, as Shopify Functions run, in every shape.
- **A private app is approved by the Organization's own administrator**, as Stripe's and Shopify's custom apps are: each version, with its scopes and their purposes, its Projects, and its outbound hosts shown, and a version that asks for more waits for that approval (section 2). OfRecord does not review it.
- **OfRecord reviews only apps listed publicly in the directory**, every version, before it can be installed: scopes against purposes, declared hosts, bundle size, an accessibility pass, and no model-written text into the record without a person.
- **Every bundle is signed**, private or public: by its publisher, and a listed one also by OfRecord after review. An install checks the signatures, and a bundle changed after signing does not install.
- **A kill list** of versions, private apps' included, is checked on a timer in SaaS and shipped with each release for boundaries; a listed version stops at once in every Organization.
- **The same limits bind every app, private or public:** UI only through `@ofrecord/ui`, no access to the page, and the App Actor's limits of section 2. An administrator's approval grants scopes; it never lifts these.
- **Boundary installs import bundles as files**, verified by signature, through the agency's change process, as they import the offline entitlement file. No vendor-hosted service is added.

The first targets are few: a panel on the Case and an action that opens a dialog OfRecord draws. Private apps per Organization come first; WebAssembly functions and a public directory follow.

**Never:** plugins that run in the page with full access, as Obsidian's do, or any partner code with access to the page, its data, or a viewer's session. A sandbox can be escaped, as Figma's first one was within months; remote rendering removes what a sandbox would have to guard.

### 8. Build order

| Layer | What | Phase |
|---|---|---|
| 1 | The App Actor, Apps, Installations, scopes as rules, uninstalling that cancels visibly | 2, with the first MCP release |
| 2 | Signed webhooks with 3-day retries, the delivery log, REST Hooks, `external_ref` and the callback on `start-case`, inbound verification | 2 |
| 3 | MCP as ADR 0017, with named toolsets, the read-only mode, and authorization managed by the identity provider | 2 |
| 4 | Teams: the chat port and core, the bot with Universal Actions, the commercial and GCC registration, then Azure Government; the tab with Graph notifications for boundary installs | 2, moved from 4 |
| 5 | Slack: one more adapter on the same chat port and core, `slack.com` or `slack-gov.com` by profile | 2, right after Teams |
| 6 | The Power Platform custom connector, generated from OpenAPI, with an import guide for GCC, GCC High, and DoD | 2, late |
| 7 | DocuSign and Granola notes as Evidence | 3, or sooner when a customer asks |
| 8 | Zapier and Make, SaaS only | When a SaaS customer asks |
| 9 | The private app platform; then WebAssembly functions and a public directory | Later |

### 9. Decisions left open

Each is open, with what settles it.

- **API versioning.** Decided by [ADR 0019](0019-api-versioning.md): `/api/v1` kept for a redesign, a dated API version on every release pinned per credential and Installation, breaking change only as a dated change module, thin webhooks, and discovery with Apps declaring what they require. Layer 6 may ship, generated against a pinned API version; layer 9's manifest names its API version and what it requires, and installing it on a deployment that lacks one is refused.
- **The WebAssembly runtime and the remote-rendering library**, imported or built, decided when layer 9 is built, under ADR 0007.
- **App platform pricing**: whether apps are a plan feature, and any share of partner revenue, under the rule that a plan never gates the record. Settled by the owner before a public directory.
- **Power Platform connector certification**, which lets a connector appear in Microsoft's catalogue but takes 10 to 14 days per release, decided when a government customer needs it.

## Alternatives considered

- **Vercel's Chat SDK as the chat layer now, rejected for now.** It would draw two card formats, the cheap part, and leave or break what a record needs: retry-safe clicks, durable work after the reply, Universal Actions, and government clouds; its Teams adapter brings the largest dependency tree in the API. Revisit as above.
- **Each platform's SDK alone, with no port, rejected.** The card, the connection, retry safety, and the rewrite of every copy would be written twice and drift apart.
- **A chat card as a Draft, sent from the web app, rejected.** It would make Teams a notification channel and fail "meet users where they are". A button OfRecord drew, pressed by a connected person, under the engine's checks and the profile's sign-in rule, is the emailed page in another wrapper.
- **Apps act only as people, rejected.** Every outside system would need a person's token, its acts would read as that person's, and they would end when that person leaves. GitHub, Linear, and Microsoft all give apps their own identity.
- **An App may decide where its scopes allow, rejected.** A review or approval stays a person's act; a Process naming an App on a submission or acknowledgement is the one opening, as for Checks.
- **Zapier or Make first, rejected as the base.** Neither is FedRAMP authorized, so neither can reach a government buyer; they come from the same generated definition for SaaS.
- **A vendor-hosted runtime for partner code, as Attio's and Slack's, rejected.** It cannot run in a boundary, and the leaders are retreating from it.
- **Partner UI in frames running the partner's own HTML, rejected as the model.** Accessibility and the look would become each partner's to keep. A frame is used only as the container for remote rendering.
- **Callback URLs as bearer capabilities, as Attio's, rejected.** Attio's live build showed an unauthenticated, never-expiring URL and waits that outlive the app.

## Consequences

- The data model gains, when each layer is built, each with `organization_id`, a row-level policy, and its test: `apps`, `installations`, the App Actor kind, `chat_identities` (platform, tenant or workspace, platform user, Actor, how established, revocation), the stored copies of each card, `webhooks` and `webhook_deliveries`, Case callbacks, and `external_ref` on Cases.
- [Process definition](../process-definition.md): the assignment policy `{ app }`, submission and acknowledgement only, and `non-human-judgement` covering it.
- The ports gain a chat port with a contract suite that every adapter runs (signed fixtures in, typed interactions out; a card in, a payload the platform's schema accepts). The profile gains a chat adapter per platform and the Microsoft cloud; each host per cloud joins the allowed-service list as a recorded decision; each runtime import (`@slack/web-api`, the Teams SDK client, a token-checking library) is recorded in `DECISIONS.md` with its ADR 0007 reason.
- [Security](../security.md) gains rows when each layer is built: an App decides a review or approval; a forged chat click; a replayed click; a webhook to a private address; an unsigned inbound event; a partner bundle reaching the page.
- The deployment kit gains the per-install Teams package: the manifest, the Azure Government bot registration runbook, and the setup policy.
- Specifications changed on acceptance: [Roadmap](../roadmap.md) (Teams to Phase 2, the build order), [API and MCP surface](../api-surface.md) (the App Actor, the channels `app:<slug>`, `teams`, and `slack`, deciding from a card at tier 4, webhooks and Installation operations for Phase 2, the MCP additions), [Glossary](../glossary.md) (App, App Actor, Installation, Scope, Approval card, Chat identity, External reference, and the Actor, Channel, Webhook, and Assignment policy entries), [Process definition](../process-definition.md), ADR 0017's status, `DECISIONS.md`, and `OPEN_QUESTIONS.md`.
