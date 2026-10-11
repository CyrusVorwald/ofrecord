# ADR 0017: The assistant acts through the product's MCP tools as the person, and drafts what is sensitive

**Status:** Accepted, 2026-10-11. Amends the rule "no model-written text reaches a person" (`DECISIONS.md`; ADR 0009, the `rationale` bullet; [Assisted submission](../assisted-submission.md), Out of scope), which now reads as below. Narrows the MCP paragraph of [API and MCP surface](../api-surface.md): a review or approval asked for over MCP is a Draft the person sends from OfRecord. Every other part of ADR 0009 stands.

## Context

The owner decided (2026-10-11) that OfRecord gets an AI assistant that helps a person with whatever they need. Anything a person can do through the API, the assistant can do, so it acts through the same registry and MCP tools as any outside client, as the person who asked, with no private back door. "Wherever is sensitive, it drafts by default, not submits." Outside MCP clients follow the same draft rules. Four things are not in question: decisions are never optimistic (principle 4); a review or approval, a waiver, and an override stay a person's act, confirmed in the engine's words; `mcp_tier4_enabled` and the profile defaults stay; and an Agent or a token acting under its own identity never decides.

The doctrine said no model-written text reaches a person. An assistant that drafts a comment or a reason cannot keep that rule as written, so the owner approved a narrower one: model-written text may reach the person who asked, labelled as written by the assistant, in the assistant and in drafts. It enters the record only when a person sends it, and the record keeps where it came from. It never appears in an Audit package or an email as the model wrote it.

Every tier is defined today ([API and MCP surface](../api-surface.md), Safety tiers), but tier 2 holds both "set a value" and "share a case with another organization", and the owner's "sensitive" line runs through the middle of it. Over MCP, confirmation is left to the client: the MCP specification puts every human-in-the-loop duty on the client and says MCP "cannot enforce these security principles at the protocol level", and the Claude app lets a person or an Organization owner set a write tool to "Always allow". A tool call over MCP is never proof that a person reviewed it.

Evidence, outside the repository:

- `~/dev/research/assistant/agent-approval-patterns.md` (2026-10-11): Linear's in-app agent driven live (it creates, comments, and deletes, in bulk too, with no confirmation; its comments read "cyrus via Linear agent", with `botActor` and `onBehalfOf` in the API; its `Draft` keeps the generated text in `generationMetadata.generatedContent`; a sent draft reads as the person's alone); the Claude app's per-tool "Always allow", "Needs approval", and "Blocked" (https://support.claude.com/en/articles/11176164-use-connectors); the MCP specification 2026-07-28, its annotations "untrusted unless they come from trusted servers" and URL-mode elicitation (https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation); Stripe's MCP, where a refund waits for a person's Approve on Stripe's own page and expires after 24 hours (https://docs.stripe.com/mcp); GitHub's coding agent, which opens a draft pull request a person merges; OpenAI's Apps SDK rule that "being able to undo an action does not, by itself, justify" calling it safe; and the prompt injection record (Willison's lethal trifecta, the GitHub MCP and Supabase MCP leaks, Salesforce ForcedLeak, OWASP LLM06).
- `~/dev/research/attio/attio-teardown.md`, verified live: Ask Attio's writes wait on the server as proposals the person edits in a card, unticking fields ("Update (2)" becomes "Update (1)") and changing values, with the edits stored beside the model's input and the agent told what changed; anything that speaks for a person is a draft (an email composer with Discard, Save as draft, and Send); its MCP has no email tools; its unattended workflow agents get read-only tools. Its gaps: after an approved edit the history reads only "Cyrus Vorwald changed Description", with no channel; the card shows new values, not old and new; preconditions are checked only after approval (an email composer was offered with no mailbox connected); Deny takes a reason in the API that the screen never sends; and any client may register anonymously, with one `mcp` scope and no administrator's list of clients.
- `docs/research/build-brief.md`, section 3a, and [API and MCP surface](../api-surface.md), Safety tiers and MCP.

## Decision

### The principle: the server decides; a client's prompt is a courtesy

Every rule below is enforced in the service, by the operation and by who can see its effect, whatever the client, the model, or the tool annotations say. This is what Stripe, OpenAI's Apps SDK ("servers must still enforce their own authorization"), and OWASP LLM06 do, and the only choice open, since the MCP specification leaves confirmation to clients the product does not control.

The assistant is not an Actor. It calls the registry's operations with the person's own credential, so row-level security, Roles, separation of duties, and the engine's checks apply to it exactly as to the person. What it does directly is the person's act on channel `assistant`; what an outside MCP client does is the person's act on channel `mcp:<client>`.

### 1. The tier mapping

The registry gains one field per contract, `assistant`: `direct`, `draft`, or `person`. A test holds every contract to one, every tier 3 operation to `draft`, and every tier 4 operation to `person`. Follows Linear's split of direct acts and drafts, made stricter where Linear confirms nothing.

| Class | What the assistant or an MCP client does | Operations |
|---|---|---|
| Tier 1, read | Acts directly | Every read and `preview`; the tier 1 writes that change nothing on the record: `generate-audit-package`, `run-checks`, `suggest-return-asks`, `mark-case-read`, the Inbox writes, `follow-case`, `unfollow-case`, `update-notification-preferences` |
| Tier 2a, internal, structured, reversible | Acts directly, shown "through the assistant" (or the client's name), with Undo in the assistant and in the toast (ADR 0013) | `create-record`, `update-record`, `upsert-record`, `link-duplicate`, `start-case`, `set-fact`, `add-evidence`, `reassign`, `claim-assignment`, `submit-form`, `create-document`, `update-document`, `create-upload`, `create-document-version`, `confirm-document-version`, `import-source-item`, `create-object`, `update-object`, `create-attribute`, `update-attribute`, `create-document-type`, `create-form`, `create-process`, `create-policy`, `create-view`, `update-view`, `create-project`, `update-project`, `restore-project`, `save-report` (2) |
| Tier 2b, sensitive | Drafted | Reaches people outside the Organization: `create-share`, `invite-external-participant`, Webhooks. Changes access or what the System does: `invite-member`, `remove-member`, `grant-role`, `revoke-role`, `delegate`, `revoke-delegation`, `update-organization-settings`, `update-project-audit-watch`. Removes something: `archive-attribute`, `archive-document`, `archive-project`, `delete-comment`, `delete-view`, `revoke-share`. Carries model-written text: `create-comment`, `update-comment`, `save-policy-version`. Cannot be taken back: `save-process-version`, `save-form-version`, `enable-template`; and in Phase 3 `apply-import`, `trigger-automation`, `run-agent` |
| Tier 3, non-judgement command | Drafted by default | `decide` and `reconfirm` on submission and acknowledgement Requirements, `add-requirement`, `remove-requirement`, `reopen-requirement`, `close-case`, `reopen-case`, `migrate-case`, `request-evidence` (2), `send-participant-request` (2) |
| Tier 4, judgement | Only ever a Draft, sent by the person from OfRecord's own page in their own session, confirmed in the engine's words | `decide` and `reconfirm` on review and approval Requirements, `waive-requirement`, `override-veto`, and any `start-case` or `decide` carrying `check_overrides` (A) |

A 2a write becomes a draft when the service, before writing, finds that it would do any of the four things that make a write sensitive:

- **It reaches someone outside the Organization**: the value, file, or Case it writes is one a Share or an External Participant can read, or it opens an Assignment that asks an External Participant.
- **It cannot be undone**: its preview supersedes a Decision or sends one back for reconfirmation, as a fact change or a new Version under the impact policy can. Undo does not bring back a Decision's standing, and OpenAI's rule holds that undo alone does not make an act safe.
- **It carries model-written text**: a `text` Attribute value, a Form response's text field, or a name the model composed. In the assistant, a value the person typed in that turn word for word, or one copied unchanged from a value the turn read, is the person's; anything else is the model's. Over MCP the server cannot see the person's words, so every free-text value is drafted. The rule is the same in both places; only what the server can prove differs.
- **The turn read text from outside the Organization** (section 5) and the write is one outsiders can see.

One departure from the research, which had them act directly: this ADR drafts the definition saves (`save-process-version`, `save-form-version`, `enable-template`), since a saved version is immutable and every new Case runs under it, as the roadmap's authoring line already says ("all proposals until saved").

### 2. The Draft

A Draft is an act prepared for one person to send: an operation from the registry and its input, held on the server, changing nothing on the record until that person sends it. It follows Linear's `Draft`, Ask Attio's server-side proposal, Stripe's approval page, and GitHub's draft pull request.

**What it holds** (table `drafts`, named in the data model for the phase that builds it):

- `operation`, the contract's name, and `input`, the model's input exactly as proposed, frozen;
- `amended_input`, the person's edits and unticked fields, kept apart from `input`, as Ask Attio keeps `input_amendment` and Linear keeps `generatedContent`;
- `case_id` and `base_version`, the Case's `version` it was drafted against, or none for a write about no Case;
- `status`: `open`, `sent`, `discarded`, or `stale`;
- `owner_actor_id`, the person who asked, who alone reads and sends it; `drafted_via`, the channel that drafted it (`assistant` or `mcp:<client>`); `why`, the reasons it was drafted (`outside`, `access`, `removes`, `text`, `irreversible`, `command`, `judgement`, `outside_text_read`);
- `sent_at` and the history entry or row its operation recorded; `discarded_at` and an optional `discard_reason`;
- `created_at` and `created_by_actor_id`, the owner, with `organization_id` and `project_id` and a row-level policy that reads the owner's own rows alone.

**How one is made.** No tool makes drafts. The assistant or the MCP client calls the operation itself, `create-share` or `decide`, and the service answers with a Draft instead of running it. "It can do anything the API can do" so stays true with no special cases. Making a Draft runs the operation's own permission and precondition checks and its preview now, as a dry run: a Draft the person could not send is refused at once with the operation's own refusal, so the person is never offered a send that cannot work (Attio's gap). The answer carries the Draft's id, the registry's confirmation text, the preview's difference, and its link.

**What the person sees.** The Draft opens as the ordinary page for the act, prefilled: the comment composer, the decision box, the share dialog, the Record's fields. Every changed value shows old and new ("Amount: 1,200.00 USD to 1,250.00 USD"), each with a box to untick, and the send button counts what it sends ("Update 2 values", then "Update 1 value"), as Ask Attio's card does, which shows new values only. The page shows who will see the result ("Visible to Ferncliff Housing Alliance"), the whole text as it will read, each link's full address with an outside address marked, and the engine's consequence.

**Sending.** `send-draft` runs the ordinary operation as the person, with its confirmation, its checks again at that moment, and `expected_version` set to the Draft's base. It is answered only to the person's own web session: an OAuth token, an MCP client, and an API token receive 403 "Only you can send this draft, from OfRecord." Tier 4 and the access writes always confirm on the page. When the person edited the Draft, the assistant's next turn reads what changed, as Ask Attio tells its agent; over MCP, the client's retry answers the same.

**Staleness**, in place of Stripe's 24-hour expiry. A Draft against a Case is stale once the Case's version has passed its base: the page says "The case changed since this was drafted." with the sentences of what changed (the 409 `changes`), and sending needs "Review again", which moves the base to now and shows the new confirmation. A command's send against a moved Case would answer 409 anyway; staleness says it before the person presses. A Draft about no Case never goes stale and is checked again on send.

**Discarding** is recorded, not erased: the row stays `discarded` with who and when. It takes an optional reason, never a required one, since principle 11 asks a reason only on Return and Reject; the reason goes to the assistant's next turn, so "no, the vendor is wrong" teaches the conversation (Attio's API takes one its screen never sends).

**Where drafts show.** In My work, under "Drafts" with a count, since a Draft waits on its owner as an Assignment does and My work answers "what is mine to do"; not in the Inbox, which tells of what others did, and nobody is told of their own act ([ADR 0016](0016-inbox-personal-notification-state.md)). On the Case, to its owner alone, as "Your draft" where the act would be done. Drafts are private to their owner, as Linear's are; a colleague never sends another's Draft, and delegation covers absence.

**Over MCP**, a drafted tool answers in plain text and a structured block: "Drafted: share Case 35 with Ferncliff Housing Alliance. Review and send in OfRecord: <link>". Where the client supports URL-mode elicitation, the answer is an `input_required` result whose URL is that page, which the specification says the client shows in full and opens where the model cannot read it; the client's retry is answered from the Draft's state: sent with its result, still open, stale, or discarded. The page checks that the signed-in person is the token's subject, and no link is signed in by itself (MCP specification, URL mode).

### 3. Attribution and provenance

Every write records its Actor and its channel wherever it records an Actor: the case history, an Attribute value, a Comment, Evidence, a File, a Form response, and the audit log. The Actor is the person; the channel names the means: `web`, `assistant`, or `mcp:<client>`. This is Linear's "on behalf of" and "via" in OfRecord's model, where the Actor is already the person; `on_behalf_of_actor_id` keeps its meaning, delegation (2), so a delegate deciding for a delegator through the assistant records all three. Attio records the person alone and cannot say which values its AI proposed.

| How it happened | Actor | Channel | History reads |
|---|---|---|---|
| The assistant acted directly (2a) | the person | `assistant` | "Rowan Reviewer set Amount through the assistant." |
| An MCP client acted directly (2a) | the person | `mcp:<client>` | "Rowan Reviewer set Amount through Claude.", by the client's name on the Organization's list |
| The person sent a Draft | the person | `web` | "Rowan Reviewer chose Approve on Approval.", with the entry's detail "Drafted by the assistant. Edited before sending." or "Drafted in Claude." |

**What the record keeps of a sent Draft.** The entry or row it recorded names the Draft (`draft_id`), who drafted it (`drafted_via`), whether the person changed it, and the SHA-256 of the model's original input. The original stays in the `drafts` row, read by its owner.

**What the case history shows, and why.** The sentence is the person's act, since they adopted it, as Linear, Gmail, and GitHub treat a sent draft. The provenance shows in the entry's detail, one click away, as principle 9 asks of every audit surface: readers of the case can learn that an act was drafted, never mistake a direct act for a reviewed one, and auditability stays the substrate.

**What the Audit package shows, and why.** Each entry, Decision, Evidence item, and Attribute row prints its channel as it does today, and for a sent Draft "Drafted by the assistant, sent by Rowan Reviewer", whether it was edited, the Draft's id, and the SHA-256 of the original input. It never prints the model's original text: the package's File reaches the requester and every Member who reads the case, and the rule keeps model text out of it. The hash lets an auditor match a copy the Organization produces.

### 4. Labelling

- **In the assistant**, every message the model writes sits under "Assistant", and its work shows as a log of what it did, in the past tense with a card for each thing it made or changed, folded by default ("Worked for 8 seconds"), as Linear's agent shows it. A direct act's card carries Undo.
- **In a Draft**, each value and passage the model wrote carries a quiet "Drafted by the assistant" (or "Drafted in Claude") until the person edits it, as Superhuman marks a draft before Accept.
- **After sending**, the text is the person's and carries no label where people read it; the record keeps the provenance (section 3).
- **Never**: model text shown as fact without a person adopting it. A Check's value still prints as parsed (ADR 0009), and notices and emailed pages carry no text a model wrote that a person did not send.

### 5. Injection defenses

- **Outside text is labelled in every tool result.** Text written by people outside the Organization (an External Participant's comment or answer, an emailed page's comment, a document's extracted text from outside, a value set on channel `portal`, `email`, or `fac`) is returned in its own field with its source, author, and Organization, never mixed into the result's prose, and tool descriptions hold no instructions (Anthropic's guidance, Microsoft's spotlighting).
- **After reading outside text, anything outsiders can see is drafted.** The service tracks, per assistant turn, whether the turn has read outside text; from then on every write whose result someone outside the Organization can see is a Draft whatever its class, marked "Drafted after reading text from outside your organization", and the assistant may not offer to send it in the conversation. Over MCP the server cannot see the client's context, so the rule there is the audience rule of 2b, which already drafts every write outsiders can see. This closes the Supabase and ForcedLeak shape, where the way out was an ordinary write.
- **No remote images.** The assistant and the Draft page load no remote image, unfurl no link, and show every link's full address; only OfRecord's own addresses open without a warning (Microsoft's fix for EchoLeak).
- **Summaries cite their evidence.** A summary the assistant writes links each claim to the Evidence item, value, or history entry it draws on and marks what came from the requester; the tier 4 page shows the engine's consequence and the Evidence, never the assistant's recommendation.
- **Unattended agents read; people write.** Phase 3 Agents get read tools only; an Agent's output lands as Evidence at a Review gate, and a write is done by a deterministic Automation or a person, as Attio's workflow agents do. The assistant works only while a person is in a turn and makes no Drafts for anyone but that person.
- **What draft and confirm does not protect against**, stated plainly:
  - a Draft that carries the injection itself, a planted link, a wrong fact, or quoted private data, which a person sends because the assistant wrote it;
  - a poisoned summary steering a person's judgement, since the confirmation says what the act does, not whether the reasoning is sound;
  - an outside MCP client, its model provider, and any other server in the same conversation, all of which see whatever OfRecord's tools return;
  - approval fatigue, and Organizations that set "Always allow" in their client;
  - many small direct writes, none of which is sensitive alone;
  - a confused deputy: a requester's text asking the assistant to read what the requester cannot, which row-level security answers only because the assistant reads as the person who asked.

### 6. The model and the profile

The assistant calls text completion through the model port (ADR 0009), a method the roadmap's Phase 3 adds beside typed decisions, with tool calls, through an adapter the profile selects and the allowed-service list holds. Zero retention stays. A profile with no text adapter has no assistant ("unavailable in this deployment"). The conversation is the person's own, kept for them, and never part of a Case or an Audit package; the tool calls it made are its work log, and the record needs nothing more, since every write names its channel. Outside MCP clients bring their own model, which the profile does not govern; that is why their writes are held to the server's rules.

### 7. Permission rules, in layers, after Claude Code's

The owner asked that the assistant's and MCP clients' permissions follow Claude Code's model (2026-10-11). Evidence: Claude Code's documentation (https://code.claude.com/docs/en/permissions, https://code.claude.com/docs/en/settings) and its public repository, read-only at `~/dev/claude-code`: the presets `examples/settings/settings-strict.json`, `settings-lax.json`, `settings-hipaa.json`, and `settings-bash-sandbox.json`, the managed policy `examples/mdm/managed-settings.json`, the hook `examples/hooks/bash_command_validator_example.py`, and the permission fixes in `CHANGELOG.md`.

**Rules.** A rule has an effect, `act`, `draft`, or `deny` (Claude Code's allow, ask, and deny), an operation (a registry name, a group, or every operation), and an optional scope: Projects, Processes by slug, MCP clients, and input fields by name (`values.amount`, `rationale`). The tier table of section 1 is the built-in rule set, the registry's `assistant` field and the runtime promotions. Every applicable rule is read and the strictest effect wins, deny before draft before act, as Claude Code's deny wins wherever it is written.

**Layers.** Organization policy, written under `org.manage`, is the managed layer: nothing below it overrides it. Then the Project, under `project.manage`. Then the person's own preferences. A lower layer may only tighten what the layer above allows; a rule that would loosen is refused when saved ("The organization drafts Create share. A project can draft or deny it."). Organization policy alone may loosen a built-in, and only one kind: a 2b Draft drafted because it removes something or cannot be taken back, such as `delete-view`, may be set to act. Nothing loosens a write that reaches outside, changes access, carries model text, follows outside text, or is tier 3; and no layer makes tier 4 anything but a person's act. The settings page shows, for each operation, the effect in force and the layer that set it, as Claude Code's `/status` lists which settings sources apply and which were skipped.

**Modes**, each set per channel (the assistant, MCP clients) at any layer, the lower only tightening:

- `read_only`, like Claude Code's plan mode and Linear's `/mcp/readonly`: every write is refused.
- `draft_all`: every write is a Draft, as Ask Attio does.
- `default`: the tiers as section 1 sets them. Claude Code's accept-edits mode, which acts on edits inside the working directory and asks for the rest, is this mode already: internal, structured, reversible writes act, the rest are drafted.

No bypass. Claude Code's `bypassPermissions` and its classifier-run auto mode have no counterpart above tier 1: every preset in its repository, the lax one and the one-line managed file included, turns bypass off (`disableBypassPermissionsMode`), and the regulated buyers OfRecord sells to are the HIPAA preset's audience.

**Clients.** The Organization's list of MCP clients, which the spec already holds, is a rule layer too: a client not on it gets no token, and a rule may name a client ("Claude may read only"). Revoking a client ends every token it holds. Attio has no such list: any client registers anonymously under one scope.

**What decided each act is recorded.** Every direct act and every Draft names the rule that decided it: its layer (`builtin`, `organization`, `project`, or `person`), its id, and its version, in the history entry's detail, the Draft, and the audit log, as Claude Code records a `tool_decision` for each answer.

**Lessons taken from Claude Code's changelog:**

- **Match names, never parse text.** Most of its permission fixes are rules that missed a shell command written another way, behind a variable, a prefix, a wildcard, or a nested script (`CHANGELOG.md`: the `BASH_ARGV0`, `rg` wildcard, zsh variable, `TZ=` prefix, and `bash -c` fixes). OfRecord's rules match registry names and structured fields from a closed list, so that class of bypass does not exist.
- **Fail closed.** A rule that cannot be read matches nothing when it allows and still binds when it denies (the fixes for a rule holding a NUL byte, an uncompilable pattern, a mistyped lock value, and a policy block with one bad value); a check that cannot run blocks the act (the fix for hooks skipped when matching failed).
- **Nothing approves itself.** A tool's description, a client, or a Draft cannot carry its own approval (the fixes for plugins and skills pre-approving their tools under managed-only rules). Tool descriptions come from the registry under code review.
- **An approval binds to one request.** `send-draft` sends the Draft and the input the page showed; a changed input is refused (the fixes for a repeated reply id approving a different prompt).

**Not taken: hooks.** Claude Code lets an organization run its own program before a tool runs. OfRecord takes no such call now: it would put an outside service in the path of every write, against each profile's allowed-service list and the request's time limit, and the deterministic places for an Organization's own logic already exist, the Process definition and its Checks before, Webhooks after. It is weighed again if an Organization brings a check rules cannot state.

**Organization settings** kept beside the rules: `assistant_enabled`, on in SaaS and off in boundary shapes until the Organization turns it on, as `mcp_tier4_enabled` is; `mcp_tier4_enabled` itself, unchanged, whose off means a client cannot draft a judgement at all; and `assistant_send_in_conversation`, off by default, letting the in-app assistant offer Send for a 2b or tier 3 Draft inside its own panel, which is OfRecord's page with the server's confirmation text, never for tier 4, the access writes, a Draft made after reading outside text, or any MCP client. No setting lets an MCP client send a Draft.

### 8. Phasing

This ADR decides the model; it does not schedule the build. The roadmap places the first MCP release in Phase 2 and text completion in Phase 3, so:

- **With the first MCP release (Phase 2):** the registry's `assistant` field and its test, Drafts and their four operations, the My work group and the Draft page, the channel on every write, provenance in the history and the Audit package, outside text labelled in tool results, the rule layers and the modes, the record of which rule decided, the client list and revocation, and the Draft link as text in every client.
- **With text completion (Phase 3):** the in-app assistant, its labels and work log, the per-turn tracking of outside text, cited summaries, and `assistant_enabled`.
- **Later, when measured worth it:** URL-mode elicitation (still marked as liable to change in 2026-07-28), and `assistant_send_in_conversation`.

### 9. Not the assistant: a fixed rule may satisfy a Requirement

The owner decided (2026-10-11) beside this ADR, and it is recorded here so the line between them is plain. A model never decides a review or approval, through the assistant, a Check, or an Agent. A deterministic rule may satisfy a Requirement by itself only where the Process definition says so, as Ramp and Brex approve a purchase within policy: "Amount under 500 USD and Vendor on the approved list". The rule is written and versioned by a person as part of the Process version and shown in its verification report; the record reads "Satisfied by the rule Small purchase, version 4, set by Avery Admin", and the Audit package prints the rule's text and the facts it read; separation of duties applies to the person who set it; and the facts it reads must be the Case's own Evidence. It changes the engine, the definition schema, and the roadmap's "reviews and approvals stay with people", so it gets its own ADR before it is built; `DECISIONS.md` records the decision and the shape chosen. It is not an assistant act and no rule of this ADR applies to it.

## Alternatives considered

- **Keep the rule: structured-only AI, rejected.** The assistant could set values and never write prose. It would refuse the owner's "help with whatever they need" at the commonest asks, a comment, a reason, a reply to a subrecipient, and push people to paste model text from another tool, where nothing records it.
- **Model text in the record freely, rejected.** Linear's agent posts comments as "cyrus via Linear agent". In an evidentiary record, text no person adopted would read as someone's account, would reach auditors and outside parties, and would carry injected instructions straight out.
- **Confirmation in the client only, as Attio's MCP and Linear do, rejected.** The specification makes it the client's duty, the client may "Always allow", and the product would be the weakest client's equal.
- **Every write marked destructive, as Attio's MCP does, rejected.** Attio's live tool list (`~/dev/research/attio/raw/mcp-tools-list.json`, 41 tools) marks its 26 reads `readOnlyHint` and all 15 writes `destructiveHint`, `create-comment` and `create-note` among them, so that every write makes the client ask; the annotation then cannot tell a comment from a removal, and a client that is told "Always allow" asks nothing. OfRecord annotates honestly, `destructiveHint` only on the operations [API and MCP surface](../api-surface.md) lists as ending or removing something, and enforces the tiers and Drafts on the server.
- **"Always allow" for writes, rejected.** Approval remembered per tool is the setting under which the GitHub MCP leak happened, and the Claude app lets an Organization owner pre-approve every write; a remembered yes is no review.
- **Every write a proposal, as Ask Attio does, rejected for 2a.** It is safest, but it makes the assistant slower than doing the act by hand for reversible internal values, and Undo with "through the assistant" in the history covers them. The mode `draft_all` gives it to an Organization that wants it.

## Consequences

- Organization, Project, and personal permission rules are stored and versioned as data the service reads on every assistant and MCP write, with their tests: a lower layer cannot loosen, deny wins, a rule that cannot be read fails closed, and tier 4 stays a person's act under every combination.
- The registry carries `assistant` on every contract, and OpenAPI and the MCP tool list carry it as `x-ofrecord-assistant`; MCP annotations stay accurate (`readOnlyHint` on reads, `destructiveHint` on every removal) as a courtesy, not a control.
- `drafts` joins the data model with its row-level policy and test when it is built; the case history, Attribute values, Comments, Evidence, Files, and Form responses gain `draft_id` where a sent Draft wrote them.
- The engine's history sentence names `assistant` as "through the assistant" and an MCP client by its name on the Organization's list.
- A review or approval asked for over MCP becomes a Draft sent from the web app, where the spec had a pending Decision confirmed in the web app or from an emailed link.
- ADR 0016's context line on model text reads as amended here.
- The Process definition's `{ agent }` assignment policy (3), which lets an Agent work a submission or acknowledgement, is reread when Phase 3's Agents are specified: the Agent's output lands as Evidence and an Automation or a person submits.
- Specifications changed on acceptance: [API and MCP surface](../api-surface.md) (the registry field, the tier split, the Drafts operations, the MCP paragraph), [Glossary](../glossary.md) (Draft, Assistant, Channel), [Data model](../data-model.md) (`drafts` named), [Assisted submission](../assisted-submission.md) (Out of scope), [Roadmap](../roadmap.md), ADR 0009's status, and `DECISIONS.md`.

## Open questions for the owner

1. **Should people outside the Organization be told that text they receive was drafted with AI?** Intercom makes it a switch, citing legal duties in some places; Gmail, Superhuman, Linear, and Attio do not label. Agency rules may decide it. Current: no label on sent text; provenance in the record.
2. **Should a tier 4 Draft also expire by time?** Current: it goes stale when the Case moves, and otherwise waits, since an approval queue spans weekends. Stripe expires its approvals after 24 hours.
3. **May a tier 4 Draft be sent from the emailed page of its Assignment?** Today a pending MCP decision may be confirmed there. Current: the web app only, in the person's own session; the emailed link still lets them decide for themselves.
4. **Who besides its owner may read a sent Draft's original model text?** Current: the owner alone; the record keeps its hash. An auditor may need it.
5. **Do the draft rules bind OAuth clients acting as a Member over REST (channel `api`)?** An agent can call REST as easily as MCP. Current: they bind the assistant and MCP; REST keeps today's tiers.
6. **May Organization policy loosen any other 2b Draft?** Current: only removals and writes that cannot be taken back may be set to act.
7. **May an External Participant connect an MCP client?** Then the Organization's own content is the outside text, and the rule of section 5 turns around.
