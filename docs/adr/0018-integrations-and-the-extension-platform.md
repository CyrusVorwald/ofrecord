# ADR 0018: Integrations and the extension platform

## Context

OfRecord meets approvers where they are: Microsoft Teams first, then Slack. Other systems should be able to send requests in, hear decisions back, and supply Evidence, and partners should one day be able to extend the product.

Four things are not in question. One registry serves every surface, and no route exists outside it ([ADR 0004](0004-modular-monolith-on-postgres.md), section 6). A decision is a command under the Case row lock ([ADR 0002](0002-pure-engine-verification-on-save.md), section 9) and is never optimistic ([ADR 0003](0003-two-class-write-model.md), section 3; [principle 4](../product-principles.md)). No integration decides a review or approval for itself: section 1 says so of Apps, and [ADR 0017](0017-people-and-agents-decide.md), section 2, says an outside client only drafts one and a press on a card is the person's own act. A boundary install, OfRecord inside an agency's own authorized cloud, makes no outbound call its profile does not list and accepts no inbound path the agency has not authorized ([ADR 0005](0005-agency-boundary-delivery.md), section 4).

Some terms used here, in plain words:

- **GCC** (Government Community Cloud) is government Microsoft 365 on commercial Azure. **GCC High** is a separate US government Microsoft 365 on Azure Government, at Defense Department Impact Level 4. **DoD** is the Defense Department's own Microsoft 365, at Impact Level 5. **Entra ID** is Microsoft's identity service; a tenant is one organization's directory in it.
- An **Adaptive Card** is Microsoft's card format, a JSON document Teams draws. **Universal Actions** is its newer button model: Teams posts the click to the app, which answers with a replacement card, and each person can see their own version of it. **Block Kit** is Slack's card format. Each platform expects its answer to a click within seconds: Slack within 3, Teams within about 5.
- **Microsoft Graph** is Microsoft 365's API. A Graph **activity feed notification** is a line in a person's Teams activity feed that opens a page.
- A **Power Platform custom connector** is an OpenAPI file that lets Power Automate, Microsoft's automation tool, call an API. An agency imports one into its own tenant; Microsoft runs it there, in every government cloud. Power Automate is authorized at FedRAMP High, the federal security baseline for high-impact systems. Zapier and Make are not FedRAMP authorized.
- **Standard Webhooks** is a published scheme for signing webhooks: an HMAC, a keyed hash, over the message id, a timestamp, and the body. **REST Hooks** are a pair of API calls an automation tool makes to subscribe a URL to events and later remove it, so it hears of events at once instead of asking every few minutes.
- **WebAssembly** is a portable binary code a host can run with no access to anything it is not given, counting the instructions it uses. **Remote rendering** means partner code describes its screen as data, and the host draws it with the host's own components, so the partner's code never touches the page.

## Decision

Values and sentences are in [DECISIONS.md](../../DECISIONS.md), the entry on Values the ADRs rely on; operations, fields, and what a card shows in [API and MCP surface](../api-surface.md), Apps and chat surfaces, and Apps, webhooks, and chat.

### 1. App authority: Apps, App Actors, and Installations

**An App** is an integration registered with OfRecord under a slug and a name: a connector OfRecord ships, a customer's own system, or, later, a partner's bundle (section 6). **An Installation** is one App installed in one Organization: the Projects chosen at install, the Scopes granted, who approved them, and its credential. Each Installation has one **App Actor**, an Actor kind beside the System and the Check Actor, named as the App is, so the history names the App as the one that acted and the Audit package prints the App's name and channel. An App acts as itself, never as a person.

- **Credential.** The Installation holds a client secret, stored as its hash, which it exchanges for a short-lived access token. The token is scoped to the Installation's Projects and Scopes, and a request may narrow it further. The Installation's API version is pinned as [ADR 0019](0019-api-versioning.md), section 4, says.
- **Scopes are registry permissions.** A Scope names a registry operation or an operation group, optionally narrowed to Projects, Processes, and input fields, in exactly the shape of the permission rules of [ADR 0017](0017-people-and-agents-decide.md), section 9, so one rule engine answers every caller. Each Scope carries the purpose the App states for it, shown at install. Row-level security ([ADR 0008](0008-authorization-in-row-level-security.md)) reads the App Actor as it reads anyone: an App sees only the Projects it was installed in.
- **What an App may do.** Tier 1 and 2a operations ([ADR 0017](0017-people-and-agents-decide.md), section 3) within its Scopes act directly. An App may never change access or the Organization's settings: those operations, and the Installation operations themselves, are refused to every App Actor ([API and MCP surface](../api-surface.md), Apps and chat surfaces, lists them). Any other 2b operation acts only when the installing administrator ticked that operation by name, recorded as the rule that decided it. A Draft needs a person to send it, so where ADR 0017's rules would draft an act, an App's call is refused in a plain sentence naming the App, and the rule that refused it is recorded.
- **Requirements.** An App never decides a review or approval. Verification on save ([ADR 0002](0002-pure-engine-verification-on-save.md), section 8) refuses a Process that names an App on one (`non-human-judgement`, [Process definition](../process-definition.md), Verification), and the engine's authority check on the Requirement's kind ([ADR 0002](0002-pure-engine-verification-on-save.md), section 3) refuses an App's Decision on one. An App may satisfy a submission or acknowledgement Requirement **only where the Process names it** in that Requirement's assignment policy ([Process definition](../process-definition.md)), the same rule the Check Actor follows. Everywhere else it adds Evidence, and a person decides.
- **Install and approval.** An Organization administrator installs; a Member may ask one to. The page shows every Scope with its purpose and the Projects chosen. A new version of an App that asks for more Scopes, Projects, or outbound hosts waits for the administrator's approval and keeps its old grants until then; a version that asks for no more applies at once.
- **Uninstalling cancels pending work, visibly.** Uninstalling, or disabling an Installation, ends its tokens and removes its Webhooks in the same transaction, and queues a repair of every open Case it touches: each open Assignment that waits on its App Actor closes as cancelled, the history saying why, and the Requirement waits on its Escalation or on no one, which the Case says, as it says for a Party with no one invited. Each outside system that was waiting on OfRecord through that App is told once, by a signed final message saying its wait was cancelled. The confirmation counts what will stop: the Cases waiting on the App and its Webhooks.

### 2. Events out: Webhooks

A Webhook delivers the change feed's events to a URL. It is one more reader of that feed, and [ADR 0012](0012-events-are-the-replication-log.md) holds what its body carries and which events reach its owner. Webhook delivery is built in house, a bounded implementation under [ADR 0007](0007-dependency-doctrine.md), section 2, not an import.

- **Signed** to Standard Webhooks: each delivery carries a message id, a timestamp, and an HMAC-SHA256 of both and the body under the subscription's secret, and a receiver refuses a timestamp too far from its clock. A secret is rotated with an overlap, during which both signatures are sent.
- **Retried** with backoff over a fixed period. Each attempt is in a delivery log the owner reads, and any delivery can be sent again by hand. After the last failure the Webhook is disabled and its owner gets an Assignment, so nothing is silently undeliverable.
- **Destinations.** In SaaS a URL that resolves to a private or reserved address is refused, at subscription and at each delivery. In a boundary install the destination host must be on the profile's allowed-service list ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md), section 5).
- **REST Hooks.** `create-webhook` and `delete-webhook` are also the subscribe and unsubscribe calls Zapier, Make, and Power Automate make, so their triggers fire at once.
- **Who may subscribe.** A Webhook reaches outside the Organization, so subscribing one is tier 2b ([ADR 0017](0017-people-and-agents-decide.md), section 3): a person's OAuth or MCP client asking for one makes a Draft. An App granted `create-webhook` at install subscribes directly within its Projects, since the administrator's approval of that Scope, with its purpose, is the review a Draft would ask for.

### 3. Requests in, and systems that wait on OfRecord

**Requests in.** `start-case` takes an optional External reference: the source system, its id for the request, and a link back. A second `start-case` with the same reference in the same Organization answers the Case the first one started, so a source system that retries cannot open two. The Case shows the reference and its link, and the Audit package prints it.

**Waiting on OfRecord.** A system that pauses until OfRecord decides, as a Power Automate flow does, names a callback URL on `start-case`. OfRecord posts the final outcome there once, signed as a Webhook is, then forgets the URL. It posts interim states (returned, delegated, overdue) as messages that do not end the wait. An answer from the callback that says the wait already ended there is recorded on the Case and not retried. The callback belongs to that one Case, expires when the Case ends or at the expiry the caller set, whichever is first, and `cancel-case-callback` ends it.

**Every call into OfRecord is verified.** Every inbound request from outside, a Slack click, a Teams invoke, a Graph notification, a DocuSign event, a Granola event, an App's call, is checked by its signature, token, or validation secret before its body is used, and refused otherwise. Nothing OfRecord issues works as a bare URL: a handle it gives an outside system for waiting work is scoped to one Case Requirement and one Installation, expires with the Requirement's deadline or the Installation, and is useless without the Installation's credential.

### 4. Approving from Teams and Slack

A press on a button OfRecord drew on a card is the person's own act, as on the emailed page ([ADR 0017](0017-people-and-agents-decide.md), section 2; section 5 there says how a press confirms an open Draft). This section says how OfRecord draws the card and records the press.

**The architecture.** OfRecord owns a thin chat port over the registry, in `packages/ports`, with an adapter per platform that the profile selects ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md), section 2). Inside each adapter OfRecord uses the platform's own official pieces where [ADR 0007](0007-dependency-doctrine.md), section 1, allows.

**The shared core**, written once and used by every adapter:

1. **The Approval card is the emailed page's content.** It is built from the same view model as the emailed page, so the two cannot drift, and shows each Outcome with the engine's confirmation sentence beside it. Slack's message text and Teams' fallback text carry the summary and the ask, which is what a screen reader and a phone notification read. What a card shows of text a model wrote follows [ADR 0017](0017-people-and-agents-decide.md)'s rule on model text (section 7): only the Outcome and reason a Draft proposes, labelled as its drafter's, such as an Agent's, and only to the people the Draft is for.
2. **A Chat identity is connected once.** The first time an unconnected person presses a button, the card offers to connect their account through a short-lived, single-use link that signs them in to OfRecord and records the connection. A matching email address is only ever a suggestion, never a connection. Removing a Member or disabling an Actor ends their connections, as it ends their links.
3. **Clicks are retry-safe, durable jobs.** The adapter verifies the request, finds the connection, and queues a decision job on the job queue ([ADR 0004](0004-modular-monolith-on-postgres.md), section 4), keyed by the platform's interaction id and the Assignment, carrying the Outcome, the Case version the card showed as `expected_version`, and the Evidence ids it showed. Only then does it answer the platform, inside the platform's deadline. A retried click finds the same job and records nothing twice.
4. **`decide` runs under the Case lock.** The worker calls `decide` through the registry as the person, on the platform's channel, as a command under the Case row lock with the engine's checks at that moment ([ADR 0002](0002-pure-engine-verification-on-save.md), section 9): eligibility, separation of duties, sign-in, a changed Case.
5. **Every copy of the card is rewritten after the outcome.** The events of the commit update every stored copy of the card for that Assignment, the decider's and those of everyone else a pool asked, to a line without buttons that says who chose what. The same happens when the decision was made on the web or by email. A refusal rewrites the card with the engine's sentence and a link to OfRecord; it is never silent.

**Never optimistic** ([ADR 0003](0003-two-class-write-model.md), section 3). From the click until the server confirms, the card says the decision is being recorded, with its buttons gone. A job that cannot finish rewrites the card to say OfRecord could not record the decision, with a link to OfRecord. No card ever stays pending or shows an outcome the server has not recorded.

**Who is signed in.** When the Organization signs its people in to OfRecord through an Entra tenant, a Teams user of that same tenant counts as signed in: Teams' token names the tenant id and the person's Entra object id, which OfRecord matches against the same two claims stored at sign-in (the sign-in's own subject is per application and does not match). Otherwise the person connects once, and the connection counts as an emailed link does: it may decide where the Requirement and the profile let a link decide, and where they ask for sign-in the card links to OfRecord.

**What a card decides, and what links out.**

- A card may decide an ordinary review or approval Requirement, and a submission or acknowledgement that needs no file, with the Outcomes that need no reason.
- These link out to OfRecord's own page: Return and Reject, and any Outcome that needs a reason or a Condition; anything that needs Evidence reviewed in full or a file added; a Requirement or profile that asks for sign-in the Chat identity does not meet; high-assurance signing; held Checks; Delegation; a Waiver or an Override.
- External Participants get no cards. They are not Members and act from their emailed link.

**Boundary installs.** Teams posts every click to the app over the public internet, and Microsoft offers no private path. A boundary install accepts no inbound path the agency has not authorized and makes no outbound call its profile does not list ([ADR 0005](0005-agency-boundary-delivery.md), section 4), so it has **no Approve button in Teams.** It has a Teams app with no bot: a personal tab, OfRecord's own web app loaded by the person's browser inside the agency's network, and Graph activity feed notifications, sent outbound to the agency's Graph host, which open the Assignment in the tab. The decision is made on OfRecord's own page, and the settings page says so plainly. A bot with buttons in GCC High or DoD is possible only where the agency authorizes the inbound path and registers the bot in its own Azure Government subscription; OfRecord ships the manifest and a runbook for it in the deployment kit.

### 5. Connectors and Evidence sources

- **Power Platform custom connector.** Generated from the OpenAPI document by the build, against a pinned API version ([ADR 0019](0019-api-versioning.md), section 4), never written by hand. An agency imports it into its own tenant in GCC, GCC High, or DoD, where Microsoft runs it, connecting as an Installation or as a person's OAuth client. Its triggers are REST Hooks (section 2).
- **DocuSign** as an Evidence source, through a port shaped like a public registry's ([ADR 0011](0011-public-registries.md), section 1): DocuSign's signed "envelope completed" event becomes Evidence, the signed document and its certificate, on a channel of its own. It never becomes a Decision.
- **Granola notes as Evidence.** A person chooses a meeting's notes for a Case; they arrive as a Document whose person's notes, AI summary, and transcript stay apart, the summary labelled as written by Granola's AI, as [ADR 0017](0017-people-and-agents-decide.md), section 7, labels model text. Choosing them is that person's act. This is a document source a person uses, not a meeting or call-recording tool, so the MCP endpoint's exclusion of those stands ([API and MCP surface](../api-surface.md), Excluded).
- **Zapier and Make,** generated from the same definition, for SaaS Organizations only: neither is FedRAMP authorized, and a feature that cannot pass a boundary's no-outbound assumption is SaaS only by profile ([ADR 0005](0005-agency-boundary-delivery.md), section 4). No boundary profile lists them.

### 6. The private app platform, later

When the earlier integrations show demand, partners and customers may build Apps that run inside OfRecord's screens. Such an App is a **signed declarative bundle**:

- **A manifest** names the App, its publisher, its version, its Scopes with their purposes, the places it appears, and each outbound host with a purpose; [ADR 0019](0019-api-versioning.md), section 9, adds its API version and the operations and features it requires.
- **Its UI is drawn only through `@ofrecord/ui`**: the App's code runs in a worker or an isolated frame with no access to the page, sends a description of its screen as data, and OfRecord draws it with its own components. The App's code holds no credential; its calls are registry operations made with the viewer's session. Accessibility is then OfRecord's guarantee, not each partner's.
- **Its logic** runs on the developer's own backend, called with signed requests, in SaaS only; or as WebAssembly functions OfRecord runs, deterministic, with no network and fixed budgets for instructions, memory, input, and output, in every shape.
- **A private App is approved by the Organization's own administrator**: each version, with its Scopes and their purposes, its Projects, and its outbound hosts shown; a version that asks for more waits for that approval, as section 1 says of every App. OfRecord does not review it.
- **OfRecord reviews only Apps listed publicly in the directory**, every version, before it can be installed: Scopes against purposes, declared hosts, bundle size, an accessibility pass, and no model-written text into the record without a person, as [ADR 0017](0017-people-and-agents-decide.md)'s rule on model text (section 7) asks.
- **Every bundle is signed**, private or public: by its publisher, and a listed one also by OfRecord after review. An install checks the signatures, and a bundle changed after signing does not install.
- **A kill list** of versions, private Apps' included, is checked on a timer in SaaS and shipped with each release for boundaries; a listed version stops at once in every Organization.
- **The same limits bind every App, private or public:** UI only through `@ofrecord/ui`, no access to the page, and the App Actor's limits of section 1. An administrator's approval grants Scopes; it never lifts these.
- **Boundary installs import bundles as files**, verified by signature, through the agency's change process, as they import the offline entitlement file, and no vendor-hosted service is added ([ADR 0005](0005-agency-boundary-delivery.md), section 5).

Which places and kinds of App come first is the [Roadmap](../roadmap.md)'s, Later.

**Never:** plugins that run in the page with full access, protected only by a trust prompt and a kill list, or any partner code with access to the page, its data, or a viewer's session. A sandbox can be escaped; remote rendering removes what a sandbox would have to guard.

## Alternatives considered

- **A third-party chat SDK as the chat layer, rejected for now.** It would draw two card formats, the cheap part, and leave or break what a record needs: retry-safe clicks, durable work after the reply, Universal Actions, and government clouds. Revisit if one meets those needs, or wrap one behind the chat port as an adapter for consumer channels in SaaS later.
- **Each platform's SDK alone, with no port, rejected.** The card, the connection, retry safety, and the rewrite of every copy would be written twice and drift apart.
- **Apps act only as people, rejected.** Every outside system would need a person's token, its acts would read as that person's, and they would end when that person leaves.
- **An App may decide where its Scopes allow, rejected.** A review or approval is never an App's, whatever its Scopes: it stays a person's act, outside the narrow cases [ADR 0002](0002-pure-engine-verification-on-save.md) and [ADR 0017](0017-people-and-agents-decide.md) allow under rules people wrote. A Process naming an App on a submission or acknowledgement is the one opening, as for Checks.
- **Zapier or Make first, rejected as the base.** Neither is FedRAMP authorized, so neither can reach a government buyer; they come from the same generated definition for SaaS.
- **A vendor-hosted runtime for partner code, rejected.** It cannot run in a boundary.
- **Partner UI in frames running the partner's own HTML, rejected as the model.** Accessibility and the look would become each partner's to keep. A frame is used only as the container for remote rendering.
- **Callback URLs as bearer capabilities, rejected.** An unauthenticated, never-expiring URL can be replayed, and its waits outlive the app.

## Consequences

- The data model, the ports and their contract suites, the deployment profiles and kit, the security table, and the Audit package each gain what these sections need when its part is built; the [Backlog](../backlog.md) lists each item with the package that builds it.
- The hosts the chat adapters and a boundary's Webhooks call are added to the allowed-service list as [ADR 0006](0006-ports-and-adapters-deployment-profiles.md), section 5, requires, and the imports the chat adapters take are recorded as [ADR 0007](0007-dependency-doctrine.md) requires.
- The open items left by these sections are elsewhere: the app platform's pricing and Microsoft's certification of the connector in [OPEN_QUESTIONS.md](../../OPEN_QUESTIONS.md), and whether the app platform's WebAssembly runtime and remote-rendering library are imported or built on the Backlog.
