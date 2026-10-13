# ADR 0017: People and Agents decide under rules, and the record proves who did what

**Status:** Accepted. Consolidates ADRs 0017 and 0020 on 2026-10-13; each part keeps the date it was first accepted, given in its section; the records it replaces are in the repository's history. Section 10 specifies the fixed rule the owner approved on 2026-10-11; it is the one decision this consolidation adds. The owner accepted ADR 0020's recommended design as a whole on 2026-10-13. The owner's own answers are marked with their dates; the rest are this record's choices to carry them out, open to the owner like any other. Nothing here is built. It relates to [ADR 0001](0001-data-and-history.md), whose row-level security reads Agents and a Draft's readers; [ADR 0002](0002-architecture.md), whose pure engine and verification on save evaluate and report the Envelope and the fixed rule, and whose dependency doctrine builds the Run loop in-house; [ADR 0003](0003-writes-sync-and-undo.md), which gives direct acts their Undo and runs every command under the Case lock; [ADR 0005](0005-agency-boundary-delivery.md), whose no-outbound rule section 16 applies to boundary installs, and whose boundary shapes start the Agent ceiling at its lowest (section 13); [ADR 0009](0009-models-and-checks.md), whose model port carries text completion, whose Checks follow section 7, and whose blind sample proves an Agent (section 14), its model gateway being a different thing from this record's gateway; [ADR 0011](0011-integrations-and-the-api.md), whose MCP endpoint is this record's gateway, whose App Scopes take section 9's rule shape, and whose Approval cards confirm Drafts as section 5 says; and [ADR 0016](0016-inbox-personal-notification-state.md), whose Inbox shows no person their own Draft (section 4) and whose notices follow section 7.

## Context

The owner decided on 2026-10-11 that OfRecord gets an assistant that helps a person with whatever they need. Anything a person can do through the API, the assistant can do, so it acts through the same registry and MCP tools as any outside client, as the person who asked, with no private back door. "Wherever is sensitive, it drafts by default, not submits." Outside MCP clients, and OAuth clients acting as a Member over REST, follow the same rules, so every surface behaves alike.

On 2026-10-13 the owner widened the direction. How a decision gets made is worth more than recording it, and durable agents make this a new era. The README's test, until then whether a feature helps an organization run a review-and-approval process an auditor will accept, became three things together: better decisions, reached faster, that the Organization can prove. An auditor's acceptance is part of "prove", no longer the whole test. People and Agents can both do anything the product allows. An Agent proposes a Draft and a person confirms it, as Claude Code does. An Organization can add permission rules and turn on an auto mode in which Agents act without asking, within those rules. The flows Obsidian is best at, writing, linking, finding, and structuring, are not dismissed because Obsidian is not built for agents: the question is what they become when people and Agents share them.

Three layers make the product under that test:

- **The record**, the proof: append-only history, pinned Policy versions and Evidence, and an Audit package that regenerates the same for the same instant ([Audit package](../audit-package.md), Determinism). Built.
- **The rules**, who and what may act and how: Drafts, permission rules, layers, and modes. Specified here, not built.
- **The workspace**, where people and Agents think, write, find, and link. Barely present: a Comment, a Policy version pasted whole ([Client architecture](../client-architecture.md), Policies), and files edited in other tools ([Documents](../documents.md)).

Each layer alone fails. Obsidian has no identity, permissions, or record, and its links resolve to the current file and cannot pin a version. Claude Code leaves no record an auditor accepts. A record with nothing upstream is a filing cabinet any agent platform can imitate with a log. Together they are defensible, because proof is what lets an Organization hand work to an Agent.

Confirmation cannot be left to the client. The MCP specification puts every human-in-the-loop duty on the client and says MCP "cannot enforce these security principles at the protocol level". The Claude app's default permission mode is Auto, in which a classifier, not a person, checks each connector call and runs those it judges lower-risk. Its connector directory's rule that destructive tools always prompt is assured only in Manual mode; whether a "Needs approval" write still prompts in Auto was not tested live, since it needed a real write. "Always allow" is one click that holds for the whole account. A tool call over MCP is never proof that a person reviewed it.

The fixed rule the owner approved on 2026-10-11, a deterministic rule a person wrote satisfying a Requirement where the Process says so, changes the engine, the definition schema, and the roadmap's "reviews and approvals stay with people", so it waited for a record of its own; section 10 is that record.

Two things are not in question: decisions are never optimistic (principle 4), and `mcp_tier4_enabled` keeps its profile defaults (the DECISIONS.md entry **Deciding a review or approval over MCP is on by default in SaaS and off in boundary profiles, under three conditions**). The code still holds the earlier line: the engine's `decideRefusal` refuses any non-person on a review or approval (`packages/engine/src/evaluate/actions.ts`), and the registry's `execute` refuses a non-person on any `personOnly` operation (`packages/service/src/registry/execute.ts`). The schema already admits an Actor of kind `agent` (`packages/db/src/schema/tenancy.ts`).

Evidence, outside the repository unless linked:

- `~/dev/research/assistant/agent-approval-patterns.md` (2026-10-11): Linear's in-app agent and its `Draft`; the Claude app's per-tool permissions (https://support.claude.com/en/articles/11176164-use-connectors); the MCP specification 2026-07-28, its annotations "untrusted unless they come from trusted servers" and URL-mode elicitation (https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation); Stripe's MCP approval page (https://docs.stripe.com/mcp); GitHub's coding agent's draft pull request; OpenAI's Apps SDK rule that "being able to undo an action does not, by itself, justify" calling it safe; and the prompt injection record (Willison's lethal trifecta, the GitHub MCP and Supabase MCP leaks, Salesforce ForcedLeak, OWASP LLM06).
- `~/dev/research/claude/areas/15-ai-assistant.md` (2026-10-11), Claude desktop 2.31226.1 driven live with its client code read.
- `~/dev/research/attio/attio-teardown.md`, verified live: Ask Attio's server-side proposals, and its gaps.
- `~/dev/research/granola/` (2026-10-11), Granola 7.637.0 driven live with its client code read: authorship, citations, and coverage notes.
- Claude Code's permissions (https://code.claude.com/docs/en/permissions, https://code.claude.com/docs/en/settings) and its public repository at `~/dev/claude-code`: the presets in `examples/settings/`, `examples/mdm/managed-settings.json`, the hook `examples/hooks/bash_command_validator_example.py`, and the permission fixes in `CHANGELOG.md`.
- The Obsidian teardown (`~/dev/research/obsidian/`, desktop 1.14.4, mapped 2026-10-11; its links' limit in `areas/08-documents-editor.md`), its takeaways re-judged on 2026-10-12, and the strategy reading of 2026-10-13 (`ofrecord-decision-workspace.md`), kept with the atlas.
- `docs/research/build-brief.md`, section 3a.

## Decision

### 1. The test, and how it is measured (2026-10-13)

The README's test is the one of Context; its words are in the DECISIONS.md entry **People and Agents decide under rules the record proves, owner decided 2026-10-13**. Each part is measured from the history, with baselines taken from existing Cases before any Agent works on them:

- **Faster:** the time from a Requirement opening to its satisfaction, which `get-process-health` already reads without a model ([Assisted submission](../assisted-submission.md), Process health).
- **Better:** fewer Decisions later returned, reopened, reversed, or found wrong when a person reviews a sample. How often a blind person's Outcome differs from an Agent's measures the Agent, not the Decision.
- **Provable:** the share of Decisions an auditor can rebuild from the Audit package alone: who or what decided, under which rule, with what in front of them.

### 2. Who acts, and as whom (2026-10-11; Agents 2026-10-13)

Every rule here is enforced in the service, by the operation and by who can see its effect, whatever the client, the model, or the tool annotations say; a client's prompt is a courtesy, as at Stripe, in OpenAI's Apps SDK ("servers must still enforce their own authorization"), and in OWASP LLM06. Claude gives drafting an email and sending it the same prompt, so a Draft is real only because the server holds it.

| Who | Acts as | Channel | May act by itself |
|---|---|---|---|
| A person | themselves | the surface they use | anything their Roles allow |
| The assistant | the Member who asked | `assistant` | what section 3's tiers and that Member's rules allow; never a judgement |
| An outside client: an MCP client, an OAuth client over REST, a person's Claude Code, an agency's own agent | the Member who connected it | `mcp:<client>`, `api:<client>` | the same |
| An Agent OfRecord runs | its own Actor (section 11) | its own, a DECISIONS.md value | what section 12's two keys allow, judgements included |
| The System, for a fixed rule | the System | the System's own | only the Decision section 10 allows |

- **The assistant is not an Actor.** It calls the registry's operations with the person's own credential, so row-level security, Roles, separation of duties, and the engine's checks apply to it exactly as to the person. It decides no judgement, since it acts in a person's turn as that person and its decision would be recorded as the person's own without the person adopting it.
- **REST OAuth clients follow the MCP rules** (owner, 2026-10-11), since an agent calls REST as easily as MCP. Wherever this record says an MCP client, the same holds for a REST OAuth client.
- **An outside client never decides a judgement**, by a rule or a mode, whatever its Member could do (owner, 2026-10-13). OfRecord sees what it served the client, not what the client's model weighed, so the act would not be provable. It drafts, and its Member confirms. A later record may admit an attested run manifest, in which the client declares its inputs by reference and hash, its model, and its tools, signed with a key the Organization registered; the record would then say the inputs were declared, never observed.
- **API tokens and Apps never decide a review or approval** ([ADR 0011](0011-integrations-and-the-api.md), sections 2 and 3).
- **The gateway** is OfRecord's MCP and REST surface under this record: Drafts, the permission rule layers, the channel on every write, and provenance, through which any outside agent acts as its Member. It is not the model gateway of [ADR 0009](0009-models-and-checks.md), section 9.

### 3. The tiers, and what makes a write sensitive (2026-10-11)

The registry gains one field per contract, `assistant`, saying whether the assistant and outside clients act directly, draft, or leave the act to the person; its values are chosen in DECISIONS.md. A test holds every contract to one, every tier 3 operation to drafting, and every tier 4 operation to the person. It follows Linear's split of direct acts and drafts, made stricter where Linear confirms nothing. Tier 2 held both setting a value and sharing a Case with another Organization, and the owner's line between what is sensitive and what is not runs through it, so it splits in two. Agents have a field of their own (section 12).

| Class | What the assistant or an outside client does | Operations |
|---|---|---|
| Tier 1, read | Acts directly | Every read and `preview`; the tier 1 writes that change nothing on the record: `generate-audit-package`, `run-checks`, `suggest-return-asks`, `mark-case-read`, the Inbox writes, `follow-case`, `unfollow-case`, `update-notification-preferences` |
| Tier 2a, internal, structured, reversible | Acts directly, shown with its channel, with Undo in the assistant and in the toast ([ADR 0003](0003-writes-sync-and-undo.md), section 6) | `create-record`, `update-record`, `upsert-record`, `link-duplicate`, `start-case`, `set-fact`, `add-evidence`, `reassign`, `claim-assignment`, `submit-form`, `create-document`, `update-document`, `create-upload`, `create-document-version`, `confirm-document-version`, `import-source-item`, `create-object`, `update-object`, `create-attribute`, `update-attribute`, `create-document-type`, `create-form`, `create-process`, `create-policy`, `create-view`, `update-view`, `create-project`, `update-project`, `restore-project`, `save-report` (2) |
| Tier 2b, sensitive | Drafted | Reaches people outside the Organization: `create-share`, `invite-external-participant`, Webhooks. Changes access or what the System does: `invite-member`, `remove-member`, `grant-role`, `revoke-role`, `delegate`, `revoke-delegation`, `update-organization-settings`, `update-project-audit-watch`. Removes something: `archive-attribute`, `archive-document`, `archive-project`, `delete-comment`, `delete-view`, `revoke-share`. Carries model-written text: `create-comment`, `update-comment`, `save-policy-version`. Cannot be taken back: `save-process-version`, `save-form-version`, `enable-template`; and in Phase 3 `apply-import`, `trigger-automation`, `run-agent` |
| Tier 3, non-judgement command | Drafted by default | `decide` and `reconfirm` on submission and acknowledgement Requirements, `add-requirement`, `remove-requirement`, `reopen-requirement`, `close-case`, `reopen-case`, `migrate-case`, `request-evidence` (2), `send-participant-request` (2) |
| Tier 4, judgement | Only ever a Draft, confirmed by the person in the engine's words (section 5) | `decide` and `reconfirm` on review and approval Requirements, `waive-requirement`, `override-veto`, and any `start-case` or `decide` carrying `check_overrides` (A) |

A 2a write becomes a Draft when the service, before writing, finds any of four things:

- **It reaches someone outside the Organization**: a Share or an External Participant can read the value, file, or Case it writes, or it opens an Assignment that asks an External Participant.
- **It cannot be undone**: its preview supersedes a Decision or sends one back for reconfirmation, as a fact change or a new Version can under the impact policy. Undo does not bring back a Decision's standing, and undo alone does not make an act safe, as OpenAI's rule holds.
- **It carries model-written text**: a `text` Attribute value, a Form response's text field, or a name the model composed. In the assistant, a value the person typed in that turn word for word, or copied unchanged from a value the turn read, is the person's; anything else is the model's. Over MCP or REST the server cannot see the person's words, so every free-text value is drafted. The rule is the same; only what the server can prove differs.
- **It follows outside text**: the turn read outside text (section 8) and outsiders can see the write.

The definition saves are drafted, where the research had them act, since a saved version is immutable and every new Case runs under it, as the roadmap's authoring line says ("all proposals until saved").

### 4. The Draft (2026-10-11; an Agent's Draft 2026-10-13)

A Draft is an act prepared for a person to confirm: an operation from the registry and its input, held on the server, changing nothing on the record until a person sends it. It follows Linear's `Draft`, Ask Attio's server-side proposal, Stripe's approval page, and GitHub's draft pull request.

**What it holds** (table `drafts`, which the [Data model](../data-model.md) leaves to this record):

- `operation`, the contract's name, and `input`, the model's input exactly as proposed, frozen;
- `amended_input`, the person's edits and unticked fields, kept apart from `input`, as Ask Attio and Linear keep theirs;
- `case_id` and `base_version`, the Case's `version` it was drafted against, or none for a write about no Case;
- `status`, whose values are chosen in DECISIONS.md, superseded among them (section 5);
- `owner_actor_id`, the person who asked, for the assistant's and a client's Draft; `drafted_via`, the channel that drafted it; `why`, the reasons it was drafted, from a closed list chosen in DECISIONS.md;
- `sent_at` and the history entry or row its operation recorded; `discarded_at` and an optional `discard_reason`;
- the model's text and the person's changes per passage, as spans, any words the person gave it (section 6), and the rule that decided it (section 9);
- `created_at` and `created_by_actor_id`, with `organization_id`, `project_id`, a row-level policy, and its test.

**Who reads it.**

- The assistant's and a client's Draft is its owner's alone, as Linear's are. A colleague never sends another's Draft, and delegation covers absence. An Organization administrator reads the original input only through section 6's logged audit view.
- An Agent's Draft is addressed to the people the Requirement asks, any one of whom may confirm it. When the Agent alone is asked, it goes to the Requirement's escalation, then the Sponsor, then the administrators, skipping anyone the engine would bar. Only those people read it, by a row policy of its own, and it cites only what every one of them may read.
- A Draft of a permission rule is addressed to the other people who may change the Organization's rules; its saver cannot confirm it (section 13).

**How one is made.** No tool makes Drafts. The caller calls the operation itself, `create-share` or `decide`, and the service answers with a Draft instead of running it, so "it can do anything the API can do" stays true with no special cases. Making a Draft runs the operation's permission and precondition checks and its preview now, as a dry run: a Draft that could not be sent is refused at once with the operation's own refusal, so no one is offered a send that cannot work, which is Attio's gap. The answer carries the Draft's id, the registry's confirmation text, the preview's difference, and its link.

**What the person sees.** The ordinary page for the act, prefilled: the comment composer, the decision box, the share dialog, the Record's fields. Values render for people, never as JSON, each under its field's label, as Claude's approval card renders a call. Each changed value shows old and new, which Claude's card lacks, with a box to untick, and the send button counts what it sends, as Ask Attio's does. The page shows who will see the result, the whole text as it will read, each link's full address with an outside address marked, and the engine's consequence. For a decision, the Evidence and the engine's consequence come first, and the proposed Outcome and reason below them, labelled as the assistant's, the client's, or the Agent's and citing by id. A judgement's page shows no summary or recommendation the assistant wrote (2026-10-11). The assistant's own tier 4 Draft still opens with its decision box prefilled, as every Draft does: its Outcome and reason are the act the person may send, labelled as the assistant's, not an argument for it. Reading the two rules of 2026-10-11 together this way is this record's choice, open to the owner. The assistant's work log renders the same fields the same way. Escape closes the page and never sends.

**Staleness**, in place of Stripe's expiry. No Draft expires on a timer, a tier 4 Draft included, since an approval queue spans weekends (owner, 2026-10-11). A Draft against a Case is stale once the Case's version passes its base, before or while its page is open. The page says so with the sentences of what changed (the 409 `changes`), and sending needs the person to review it again, which moves the base to now and shows the new confirmation. A command's send against a moved Case would answer 409 anyway; staleness says it before the person presses. The wording follows Claude's, with "case" for "request" as the glossary asks. A Draft about no Case never goes stale and is checked again on send.

**Discarding** is recorded, not erased: the row stays with who and when, and an optional reason, never a required one, since principle 11 asks a reason only on Return and Reject. The reason goes to the assistant's next turn, a client's retry, or the Agent's next Run, so a refusal teaches the conversation, where Claude's Decline takes no reason.

**Where Drafts show.** The assistant's and a client's Draft shows in My work, in a group of its own with a count, since it waits on its owner as an Assignment does; not in the Inbox, which tells of what others did, and nobody is told of their own act ([ADR 0016](0016-inbox-personal-notification-state.md)). Open ones lead the command palette's first group on every page, as Claude lists a pending approval; choosing one opens its page and sends nothing. On the Case it shows to its owner alone, where the act would be done. Where an Agent's Draft and a permission rule's Draft show, beyond their own page and, for an Agent's, the emailed page and a card (section 5), is not decided: each is another's act, so the Inbox's reason does not keep them out, and the package that builds them settles it.

**Over MCP**, a drafted tool answers in plain text and a structured block with the Draft's link, or, where the client supports URL-mode elicitation, an `input_required` result whose URL is that page, which the client opens where the model cannot read it. A retry is answered from the Draft's state. The page checks that the signed-in person is the token's subject, and no link signs anyone in.

**Measured.** How each Draft fared (sent as is, edited, or discarded), the time from drafting to confirming, and which Evidence the person opened, so a Process shows whether its Drafts are read or stamped.

### 5. Confirming a Draft (2026-10-11; from the emailed page and cards 2026-10-13)

Only a person confirms a Draft, in their own web session, from their own emailed link, or on their own card. An Agent never confirms one, its own or another's.

- **In the web app**, `send-draft` runs the ordinary operation as the person, with its confirmation, its checks again at that moment, and `expected_version` set to the Draft's base. It answers only the person's own web session; an OAuth token, an MCP client, and an API token receive 403. Tier 4 and the access writes always confirm on the page. When the person edited the Draft, the assistant's next turn reads what changed, as Ask Attio tells its agent, and a client's retry answers the same.
- **From the emailed page and a card** (owner, 2026-10-13). The decision buttons of an Assignment's emailed page and of its Teams or Slack card ([ADR 0011](0011-integrations-and-the-api.md), section 6) carry the id of any open Draft on that Assignment the person may confirm, from an Agent, the assistant, or an outside client. The press sends the Outcome and reason the page shows. If they equal the Draft's, the Draft is confirmed as is; if the person changed them, it is confirmed after edits. If the Case moved since the Draft was made, the page shows the Case as it now stands, the press records the person's own Decision, and the Draft is superseded. There is no separate Send. It adds no authority, since the person can decide there already, and the press stays the person's own act on that surface's channel.
- **An approval binds to one request.** What is sent is the Draft and the input the page showed; a changed input is refused, after Claude Code's fix for a repeated reply id that approved a different prompt.

### 6. Attribution, provenance, and labelling (2026-10-11)

**Every write records its Actor and its channel** wherever it records an Actor: the case history, an Attribute value, a Comment, Evidence, a File, a Form response, and the audit log. For the assistant and outside clients the Actor is the person, and the channel names the means, a client by its name on the Organization's list, as Linear records "on behalf of" and "via". `on_behalf_of_actor_id` keeps its meaning, delegation, so a delegate deciding for a delegator through the assistant records all three. A sent Draft is recorded on the channel it was sent from, with the channel that drafted it. Attio records the person alone and cannot say which values its AI proposed.

**A sent Draft in the record.** The entry or row it recorded names the Draft (`draft_id`), who drafted it (`drafted_via`), whether the person changed it, and the SHA-256 of the model's original input. The original stays in the `drafts` row with the person's own words when they gave any, such as a rough reason the assistant was asked to improve, as Granola keeps raw notes beside every version. The sent text, the model's original, and the person's own words are three things, and none overwrites another. Its owner reads them, and so does an Organization administrator, only through an audit view of the Draft whose every opening the audit log records (owner, 2026-10-11). No other surface shows them.

**The case history and the Audit package.** The history's sentence is the person's act, since they adopted it, as Linear, Gmail, and GitHub treat a sent draft. The provenance shows in the entry's detail, one click away, as principle 9 asks, so no reader mistakes a direct act for a reviewed one. The Audit package prints every row's channel, and for a sent Draft who drafted and who sent it, whether it was edited, the Draft's id, and the original's hash, which lets an auditor match a copy the Organization produces. It never prints the model's original text (section 7).

**Labelling.**

- In the assistant, every message the model writes sits under the assistant's name, and its work shows as a log of what it did, in the past tense, a card for each thing it made or changed, folded by default, as Linear's agent shows it. A direct act's card carries Undo.
- In a Draft, each value and passage the model wrote carries a quiet label naming the assistant or the client, as Superhuman marks a draft before Accept. Once the person edits a passage the label says so, and it stays until the Draft is sent. A passage the person wrote whole carries none.
- Provenance is stored, never worked out from the text: per passage, the model's text and the person's changes as character ranges of the text as it stands, so the label, the audit view, and the record read the same spans. Granola works authorship out again from the current text, so one added word turns a model's paragraph into the person's, an undone edit is forgotten, and a passage cannot be part each.
- Never by colour alone: a text label, or an icon with an accessible name, colour an extra cue at most, every part meeting WCAG 2.2 AA in both themes. Colour alone fails WCAG 1.4.1, and Granola's grey misses AA's contrast.
- After sending, the text is the person's and carries no label where people read it, as Gmail treats a sent draft. People outside the Organization are not told that it was drafted with AI unless the Organization turns on `disclose_assistant_drafting` (owner, 2026-10-11), which adds one line under such text wherever someone outside reads it: a Share, an External Participant's view, a notice, or an emailed page. Intercom makes the same choice a switch, and some agencies' rules may require it. Whatever the setting, the record keeps the provenance.

The engine's sentences for each channel and for a sent Draft, and the labels' words, are chosen in DECISIONS.md.

### 7. Where text a model wrote may appear (2026-10-11; an Agent's text 2026-10-13)

The doctrine once said no model-written text reaches a person. An assistant that drafts a comment or a reason cannot keep that, so the owner approved a narrower rule on 2026-10-11, widened for Agents on 2026-10-13. It governs every surface: [ADR 0009](0009-models-and-checks.md) section 6 applies it to Checks, [ADR 0011](0011-integrations-and-the-api.md) section 6 to cards, and [ADR 0016](0016-inbox-personal-notification-state.md) to notices and the Inbox.

- **Before anyone adopts it**, model-written text reaches only the person who asked, in the assistant, and a Draft's only the people the Draft is for: its owner, for the assistant's and a client's, and the people it is addressed to, for an Agent's. It is always labelled as the assistant's, the client's, or the Agent's, and shows in the assistant, on the Draft's page, on the emailed page, and on a card.
- **It enters the record when a person sends it**, as the person's, with its provenance kept (section 6). The exception is an Agent's own Decision, which no person adopted: it always carries its reason, and the Audit package prints it labelled as the Agent's, since a Decision without its reason cannot be proved.
- **Never as the model wrote it in an Audit package** for a sent Draft, since the package's File reaches the requester and every Member who reads the Case. The package prints the sent text and the original's hash.
- **Never in a notice.** Notices carry no text a model wrote that a person did not send, and notices to External Participants carry no text an Agent wrote.
- **Never as fact.** No model text shows as fact without a person adopting it. A Check's answer carries no text and prints as parsed.

### 8. Injection defenses (2026-10-11; an Agent's Run 2026-10-13)

**Outside text** is text written outside the Organization: an External Participant's comment or answer, a comment from an emailed page, text extracted from a Document from outside, and a value set on channel `portal` or `email` or by a public registry. For an Agent's Run it also covers a Check answer that read any of these.

- **Labelled in every tool result.** Outside text is returned in its own field with its source, author, and Organization, never mixed into the result's prose, and tool descriptions hold no instructions (Anthropic's guidance, Microsoft's spotlighting).
- **After the assistant reads it, anything outsiders can see is drafted.** The service tracks per turn whether the turn has read outside text. From then on every write someone outside can see is a Draft whatever its class, marked as drafted after outside text, and the assistant may not offer to send it in the conversation. Over MCP or REST the server cannot see the client's context, so the rule there is 2b's audience rule, which already drafts every write outsiders can see. This closes the Supabase and ForcedLeak shape, where the way out was an ordinary write.
- **An Agent's Run that read it makes no Decision by itself**, and drafts every write the assistant drafts after outside text; the Draft says it read outside text. A Process version may allow such a Decision for a named Requirement, only under a permission rule a second person confirmed, and the record says so (owner, 2026-10-13). No layer, rule, or mode loosens it otherwise (section 13). It keeps vendor quotes, subrecipient reports, and audit results in people's hands; auto reaches values people typed and judgements over the Organization's own text.
- **The steering probe is a tripwire** ([Assisted submission](../assisted-submission.md), Adversarial input). A hit forces a Draft; a miss proves nothing.
- **No remote images.** The assistant and the Draft page load no remote image, unfurl no link, and show every link's full address; only OfRecord's own addresses open without a warning (Microsoft's fix for EchoLeak).
- **A citation is an id, never matched text.** Every citation names what it cites by id: an Evidence item and its Version, with the span where it has one, a Policy version span, a Decision, a history entry, a value, or a Comment. It is never found again by its quoted text, and never cites text a model wrote, the assistant's own earlier answers included; such a citation is refused when the answer is made. A quoted passage must equal the cited span, checked by code. Its card shows the source's kind, author, and time from the cited row. A citation whose id no longer resolves, or that the reader cannot read, shows as unavailable, never as a quote. One of Granola's text-matched citations quoted the model's own summary under a person's name, then led nowhere.
- **Summaries cite their Evidence and say what they read.** A summary links each claim to what it draws on and marks what came from the requester. Each summary and answer ends with a short note of what it covered and the Case version it was made at, so a reader sees its reach and whether the Case has moved on. A template's section with nothing to draw on says so, never with a sentence the model made up. A judgement's page shows no summary or recommendation the assistant wrote (section 4).
- **Reads are limited to the readers.** An Agent reads as itself, so its Draft cites only what every person it is addressed to may read, checked when it is made and when it is opened.
- **The assistant works only while a person is in a turn** and makes no Drafts for anyone but that person.

Draft and confirm does not protect against: a Draft that carries the injection itself, a planted link, a wrong fact, or quoted private data, which a person sends because the assistant wrote it; a poisoned summary steering a person's judgement, since the confirmation says what the act does, not whether the reasoning is sound; an outside client, its model provider, and any other server in the same conversation, all of which see whatever OfRecord's tools return; approval fatigue, and Organizations that set "Always allow" in their client; many small direct writes, none sensitive alone; and a confused deputy, a requester's text asking the assistant to read what the requester cannot, which row-level security answers only because the assistant reads as the person who asked.

### 9. Permission rules, layers, and modes (2026-10-11; the Agent modes 2026-10-13)

The owner asked on 2026-10-11 that permissions follow Claude Code's model. The rules are stored in `permission_rules`, which the [Data model](../data-model.md) leaves to this record.

**Rules.** A permission rule has an effect, act, draft, or deny (Claude Code's allow, ask, and deny), an operation (a registry name, a group, or every operation), and an optional scope: Projects, Processes by slug, clients, Agents, and input fields by name (`values.amount`, `rationale`). Section 3's tiers are the built-in rule set: the registry's `assistant` field and the runtime promotions that draft a 2a write. Every applicable rule is read and the strictest effect wins, deny before draft before act, as Claude Code's deny wins wherever it is written. The identifiers of effects and layers are chosen in DECISIONS.md.

**Layers.** Organization policy, written under `org.manage`, is the managed layer: nothing below overrides it. Then the Project, under `project.manage`, then the person's own preferences. A lower layer may only tighten; a rule that would loosen is refused when saved, in a sentence naming what the layer above set. For the assistant and outside clients, Organization policy alone may loosen a built-in, and only one kind: a 2b write drafted because it removes something or cannot be taken back, such as `delete-view`, may be set to act. No other 2b write may be loosened for now (owner, 2026-10-11). For them nothing loosens a write that reaches outside, changes access, carries model text, follows outside text, or is tier 3, and no layer makes tier 4 anything but a person's act. The settings page shows, per operation, the effect in force and the layer that set it, as Claude Code's `/status` lists its sources. The Claude app holds the same order: an Organization's "Restrict to Ask" on a tool still asks when the person has chosen "Skip all approvals" (from its client code), so the ceiling above beats the bypass below.

**Modes for a channel** (the assistant, MCP clients, REST OAuth clients), set at any layer, the lower only tightening, their identifiers in the DECISIONS.md entry **People and Agents decide under rules the record proves, owner decided 2026-10-13**: reading only, like Claude Code's plan mode, where every write is refused; drafting everything, as Ask Attio does; and the default, section 3's tiers, which is Claude Code's accept-edits mode already. A channel has no bypass above tier 1, unlike Claude Code's `bypassPermissions` and the Claude app's Auto: every preset in Claude Code's repository, the lax one and the one-line managed file included, turns bypass off (`disableBypassPermissionsMode`), and OfRecord's regulated buyers are the HIPAA preset's audience.

**Modes for an Agent** (2026-10-13), never for a channel, join these: one in which an Organization permission rule may let a named Agent act on named operations, and an auto mode in which, inside the Envelope, the default is to act. Auto is permission rules evaluated in code against registry names and structured fields. It is never a classifier. A person's or a Project's layer may only lower an Agent's mode.

**Clients.** The Organization's list of OAuth clients, for MCP and REST alike, is a rule layer too: a client not on it gets no token, a rule may name a client, and revoking a client ends every token it holds. Attio lets any client register anonymously. In the first release only a Member may connect a client (owner, 2026-10-11). Were an External Participant to connect one, the Organization's own content would be the outside text and section 8 would turn around, so allowing it needs its own decision.

**What decided each act is recorded.** Every direct act, Draft, and Agent act names the rule that decided it, by layer, id, and version, in the history entry's detail, the Draft, and the audit log, as Claude Code records a `tool_decision` for each answer.

**Lessons from Claude Code's changelog.** Match names, never parse text: most of its permission fixes are rules that missed a shell command written another way, and OfRecord's rules match registry names and structured fields from a closed list, so that class of bypass does not exist. Fail closed: a rule that cannot be read matches nothing when it allows and still binds when it denies, and a check that cannot run blocks the act. Nothing approves itself: a tool's description, a client, or a Draft cannot carry its own approval, and tool descriptions come from the registry under code review. An approval binds to one request (section 5).

**Not taken: hooks.** Claude Code lets an organization run its own program before a tool runs. Here it would put an outside service in the path of every write, against each profile's allowed-service list and the request's time limit, and an Organization's own logic already has deterministic places: the Process definition and its Checks before, Webhooks after. It is weighed again if an Organization brings a check rules cannot state.

**Organization settings** beside the rules: `assistant_enabled`; `mcp_tier4_enabled`, unchanged, whose off means a client cannot draft a judgement at all; `assistant_send_in_conversation`, which lets the in-app assistant offer Send for a 2b or tier 3 Draft inside its own panel, OfRecord's page with the server's confirmation text, never for tier 4, the access writes, a Draft made after outside text, or any outside client; and `disclose_assistant_drafting` (section 6). No setting lets an MCP or REST client send a Draft. Their defaults are chosen in DECISIONS.md.

### 10. A fixed rule may satisfy a Requirement (approved 2026-10-11; specified 2026-10-13)

The owner approved on 2026-10-11 that a deterministic rule may satisfy a Requirement by itself where the Process definition says so, as Ramp and Brex approve a purchase within policy. Its reversible choices, the sentence the record reads, and the authority the Decision records are in the DECISIONS.md entry **A fixed rule may satisfy a Requirement where the Process says so**. Its shape:

- **A rule on the Requirement.** `satisfiedWhen` holds a name and `when` tests, the same tests and rule tables as `appliesWhen`, which the engine evaluates as pure tests ([ADR 0002](0002-architecture.md), section 3). It is not a new satisfaction kind, since `satisfiedBy` counts Decisions and the rule makes one, and it is allowed only with `satisfiedBy` any. A person writes and versions it as part of the Process version.
- **What it records** is a Decision that satisfies the Requirement. It never returns, rejects, vetoes, waives, or overrides. Which Outcome it records where more than one satisfies, and that it never records one that sets a Condition, are that DECISIONS.md entry's values.
- **When it is applied.** The System records the Decision under the Case lock, as a command. When exactly is this record's choice, reversible and open to the owner: in the transaction of any command after which evaluation finds the Requirement open and the rule's tests true, whether that command set the facts or opened the Requirement with them already true, as the System's own history entry after that command. The command's preview shows it, as it shows any consequence.
- **What it may read.** Each fact its tests read must have come from a Form response bound to the Case as Evidence. Otherwise the rule does not apply and the people its assignment policy names are asked. The Decision cites that Evidence.
- **Separation of duties** treats the person who saved the Process version as the decider. The rule does not apply to a Case that person started or where `distinctFrom` bars them, and people are asked instead.
- **A change reopens it for people.** A change to a fact it read supersedes its Decision and reopens the Requirement for people to decide, whatever the impact policy, since a rule's Decision holds no judgement to keep.
- **Verification.** The verification report names every Requirement a fixed rule may satisfy, and verification refuses a fixed rule on a Requirement whose `satisfiedBy` is anything but any.
- **The record.** The System records the Decision, naming the rule, the Process version, and the person who saved it. The Audit package prints the rule's text and the facts it read beside the Decision.
- **Everywhere.** It works in every profile, boundary installs included, and needs no model and no permission rule.

This amends the roadmap's "reviews, approvals, waivers, and overrides stay with people" for rules a person wrote (the DECISIONS.md entry). The System records the rule's Decision, and separation of duties counts the person who saved the Process version as its decider. This record reads the glossary's System Actor, which "never decides a review or approval", as still true, since the System judges nothing and records what a rule a person wrote decides. That reading is this record's choice, open to the owner, and the glossary's wording changes with the build package.

### 11. The Agent (2026-10-13)

- **Identity.** An Actor of kind `agent`, with its own grants, as the Check Actor has, writing on its own channel. The record never shows an Agent's act as a person's.
- **Version.** A version fixes the Agent's goal, instructions, tools, pinned model, and the code that assembles its inputs from references. Any change saves a new version, which starts able to draft only, and its track record starts again.
- **Sponsor.** An active Member answers for the Agent. Its permissions are its tools intersected with its Sponsor's live grants, as an API token's are. If the Sponsor loses that authority, the Agent is suspended and an Assignment goes to the administrators.
- **Budget.** Limits per Run and per day on model use, time, acts, amounts, and open Drafts. At a limit the Run pauses and the Sponsor is asked.
- **Assignment.** An assignment policy may name an Agent on any Requirement kind. The Case says whom it waits on, an Agent by its name.
- **Runs.** A Run wakes on an event, a deadline, a resolved Draft, or a Member's mention, and resumes from the Case as it stands and the fate of its earlier Drafts. Nothing depends on a model's context surviving between Runs.
- **Notes and steering.** An Agent's working notes are a Document per Case, not Evidence until a person adds them. A Member steers it by mentioning it, by editing or discarding its Draft with a reason, by pausing it, or by lowering its mode. An External Participant's mention is outside text, read and labelled, never obeyed. An administrator can pause every Agent at once.

### 12. Two keys: the Envelope and the permission rule (2026-10-13)

An Agent acts without a person's confirmation only when two independent keys both say it may. Either can refuse, and a refusal leaves a Draft.

- **The Envelope** is part of the Process version, written by its author and verified on save. It names the operations and Outcomes an Agent may perform on named Requirements, each with `when` tests and rule tables, the same pure tests as `appliesWhen`, so the engine evaluates it without a model. The verification report names every Requirement an Agent may decide. A Process with no Envelope lets no Agent act by itself: this is the per-Process opt-in.
- **The permission rule** is section 9's, in its layers and an Agent's modes, the strictest effect winning.
- **What an Agent never does at all** is waive a Requirement or override a veto (owner, 2026-10-13). It may draft anything else its tools reach.
- **What an Agent drafts but never does by itself.** Operations that change who is asked or the rules themselves: removing a Requirement, reassigning, taking from a pool, delegating, saving a definition or a Policy, and every setting, grant, permission rule, and mode. No Envelope can name them. The registry's `agent` field, beside `assistant`, says per operation whether an Agent never does it, only drafts it, or may act on it inside an Envelope, held by a test; its values and the operations the test holds are in the DECISIONS.md entry **People and Agents decide under rules the record proves, owner decided 2026-10-13**.
- **A rule from a Draft.** An administrator may make a permission rule from a Draft, after seeing how many past Cases it would have reached. A person's repeated confirmations never become a rule by themselves.

### 13. The floor (2026-10-13)

No layer, rule, or mode loosens these, except where a line says how. Each is a check in the service.

- Every permission rule, mode change, and Agent names an accountable Member. If that Member loses the authority, it is suspended until a current holder reaffirms it.
- Letting an Agent act on a judgement takes a second person: one who may change the Organization's rules saves the permission rule, and a different one confirms it (owner, 2026-10-13). An Organization where one person holds that authority stays at Drafts.
- Separation of duties binds the Agent, its Sponsor, and the rule's setter as deciders. An Agent never decides a Case any of them started or where `distinctFrom` bars them. Agents that share a Sponsor or a pinned model count as one decider toward a count of distinct deciders, since their errors are not independent.
- An Agent never confirms a Draft (section 5), and never changes permission rules, modes, budgets, grants, or settings by itself; it may draft such a change for a person.
- An Agent's act rests only on values a person supplied or confirmed. A value an Agent itself wrote, if read for a Decision, makes the Decision a Draft.
- A Run that read outside text decides nothing by itself, except by section 8's route.
- Some Outcomes stay Drafts under every layer in the first release (owner, 2026-10-13); the DECISIONS.md entry **People and Agents decide under rules the record proves, owner decided 2026-10-13** names them. What section 12 says an Agent never does stays so.
- No proof, no act: the act and its record commit together under the Case lock, or neither does.
- The deployment profile sets a ceiling for Agents, `agents_ceiling`, as it caps Checks, and boundary shapes start it at its lowest; its values are in the same entry.

### 14. The path to an Agent's approval (2026-10-13)

An Agent decides a review or approval by itself only after all of these, in order:

1. The profile's ceiling for Agents (section 13), which the operator sets, allows acting.
2. The Process author saves a version whose Envelope names the Requirement and the Outcomes, and its verification report says so.
3. The Agent proves itself there. It drafts, and its proposed Outcome is scored against the Outcome a person records blind at the same Case version, a wrong approval and a wrong return counted apart, since a wrong approval may move money or access. While it proves itself, its proposal is withheld from the people deciding in a blind sample, as a `decide` Check is sampled ([Assisted submission](../assisted-submission.md), Sampling; [ADR 0009](0009-models-and-checks.md), section 7). The bound and the sample rate are in the DECISIONS.md entry **People and Agents decide under rules the record proves, owner decided 2026-10-13**.
4. The permission rule is tried as a dry run, then against closed Cases read as of their decision times, saying how many it would have decided and where people decided otherwise.
5. One administrator saves the permission rule, naming the customer's auditors who accepted Agent decisions on that Process and when (owner, 2026-10-13), and a second administrator confirms it. The record keeps both and the auditors' names.

An Agent whose agreement falls is dropped back to drafting, and its Sponsor is asked.

### 15. What the record keeps of an Agent's act (2026-10-13)

One append-only row per Agent act, written in the act's transaction. The history entry, Decision, Evidence, Attribute value, or Comment points to it, as to a sent Draft (section 6). It keeps:

- who: the Agent, its version, and its Run, the Sponsor, the channel, and the person who confirmed, if one did;
- how: confirmed as is, confirmed after edits, or acted under a rule; the Draft and its route; the times;
- the two keys: the Envelope's Process version, id, text then, and author; the permission rule's layer, id, version, text then, setter, accountable Member, and second confirmer; each test with the value it read; the mode and ceiling in force;
- what it read: every source by id, Version, and hash, whether it was outside text, whether an Agent last wrote it, and the Case version read;
- what it produced: the operation, the input's hash, the history entry, and the reason with its authorship;
- the guards: the budget left, and whether the act was in a blind sample.

It keeps references and hashes, not verbatim prompts: verbatim prompts would store outsiders' text, and the references let an auditor rebuild what was read.

The engine renders every Agent act as a sentence naming the Agent and its version, the Outcome, the mode, the Envelope and its author, and the permission rule and its setter. The Audit package adds the decider, Envelope, rule, and mode to each Decision, the Agents to its Actors, a section of Agent acts beside the automated checks, the permission rules in force at the package's instant, and every Draft's fate: sent as is, edited, discarded with its reason, stale, or superseded. A proposal a person overrode is part of how the decision was made. The package stays deterministic. Evidence bytes in the package come before any Agent decides a judgement, since an auditor must be able to see what the Agent read.

An Agent's act reopens as a fixed rule's does (section 10): a change to a fact or Evidence Version it read supersedes it and reopens the Requirement for people, whatever the impact policy, since it holds no person's judgement to keep.

### 16. The model, the profile, and boundary installs (2026-10-11; boundary installs 2026-10-13)

- The assistant calls text completion through the model port ([ADR 0009](0009-models-and-checks.md)), a method Phase 3 adds beside typed decisions, with tool calls, through an adapter the profile selects and the allowed-service list holds. Zero retention stays. A profile with no text adapter has no assistant, and says so. A hosted Agent likewise needs a text endpoint the profile authorizes.
- The conversation is the person's own, kept for them, and never part of a Case or an Audit package. Its tool calls are its work log, and the record needs nothing more, since every write names its channel.
- Outside clients bring their own model, which the profile does not govern; that is why their writes are held to the server's rules.
- A boundary install calls nothing outside its boundary and may have no model. It keeps everything that needs no model: permission rules and Drafts, the floor, the record, typed references, filters, working text, and the fixed rule. Its own agent may connect inward as an outside client once the Organization allows it, and drafts. "Faster" is weaker there; "provable" is whole.

### 17. The workspace (2026-10-13)

The workspace takes Obsidian's flows into the Case, bound to its Requirements, and nothing outside a Case, Record, or Policy:

- **References both ways.** A reason, Comment, or page cites a Policy version span, an Evidence Version span, or a Decision by id and version, and the cited item lists everything that cites it, counted over what the reader may read. Links stay pinned to the version cited, which Obsidian cannot do.
- **Questions that replay.** Filters by Attribute value, and every question asked toward a Decision stored with its filter, instant, and the rows it returned, so it can be asked again as of then.
- **Working text.** Memoranda, determinations, analyses, and minutes are authored pages kept as Documents, not as Forms with rich-text fields (owner, 2026-10-13). A page is written on the server revision by revision, each revision kept with its author spans, person or Agent. Freezing it makes a Version only when every reference resolves and every quotation equals what it cites; the Version, whose source is OfRecord itself, is then Evidence like any other. One writer at a time comes first, with suggestions arriving as Drafts, from outside clients at once and from Agents once they run; several writers at once come later. A page is soft data until frozen, so it needs no Case lock, and it never becomes a Decision by itself.
- **Files for outside agents, later.** A Case's material may be exposed to an outside agent as resources and, later, as a folder it pulls; every change it makes comes back as Drafts. Files never become the record's source of truth, nothing merges silently, and an embed never shows a later version than the one cited.

### 18. Phasing (2026-10-11; reordered 2026-10-13)

This record decides the model; the roadmap schedules it. The gateway first, hosted Agents second (owner, 2026-10-13).

1. **The gateway, with the first MCP release (Phase 2):** the registry's `assistant` field and its test; Drafts, their four operations, their page, and their group in My work and the palette; the channel on every write; provenance in the history and the Audit package, with the logged audit view of a Draft's original; outside text labelled in tool results; the rule layers, the channel modes, and the record of which rule decided; the client list and revocation, binding REST OAuth clients too; `disclose_assistant_drafting`; the Draft link as text in every client; and confirming any open Draft from the emailed page and cards (section 5).
2. **The workspace's first slice, right after it in Phase 2** (owner, 2026-10-13): typed references both ways, filters and replayable questions, and working text with one writer. It needs no model of OfRecord's.
3. **The fixed rule** (section 10): a Decision made with no model, in every profile.
4. **With text completion (Phase 3):** the in-app assistant, its labels and work log, the per-turn tracking of outside text, cited summaries, and `assistant_enabled`. Then hosted Agents: the Agent Actor with its Sponsor and version, routed Drafts and their row policy, the `agent` field, the Agent modes, and the Agent act row, all from their first migrations, since an insert-only table cannot gain values for rows already written; then Agents on submissions and acknowledgements, then on one review Requirement after it has proved itself. Importing historic trackers as closed Cases leads Phase 3, since it gives section 1's baselines.
5. **Later, when measured worth it:** URL-mode elicitation, still marked as liable to change in the 2026-07-28 specification, and `assistant_send_in_conversation`.

## Alternatives considered

- **Structured-only AI, keeping the old rule.** Rejected: the assistant would refuse the commonest asks, a comment, a reason, a reply to a subrecipient, and push people to paste model text from another tool, where nothing records it.
- **Model text in the record freely**, as Linear's agent posts comments. Rejected: in an evidentiary record, text no person adopted would read as someone's account, reach auditors and outside parties, and carry injected instructions straight out.
- **Confirmation in the client only**, as Attio's MCP and Linear leave it. Rejected: the client may "Always allow" or let a classifier approve, and the product would be the weakest client's equal.
- **Every write marked destructive**, as Attio's MCP marks all its writes, plain creates included (`~/dev/research/attio/raw/mcp-tools-list.json`). Rejected: the annotation then cannot tell a comment from a removal, and a client told "Always allow" asks nothing. OfRecord puts `destructiveHint` only on the operations [API and MCP surface](../api-surface.md) lists as ending or removing something, and enforces tiers and Drafts on the server.
- **"Always allow" for writes.** Rejected: approval remembered per tool is the setting under which the GitHub MCP leak happened, and a remembered yes is no review.
- **Every write a proposal**, as Ask Attio does. Rejected for 2a: slower than the act by hand for reversible internal values, which Undo and the channel in the history cover. The drafting-everything mode gives it to an Organization that wants it.
- **Agents read, people write.** Rejected by the owner (2026-10-13): it leaves the product a filing cabinet for decisions made elsewhere, and the work moves to tools that keep no proof.
- **Outside clients deciding under a rule.** Rejected by the owner (2026-10-13), for section 2's reason.
- **Hosted Agents before the gateway.** Rejected by the owner (2026-10-13): the gateway serves the agents customers already have, works in every profile, and builds the Drafts and rules hosted Agents need anyway.
- **The workspace in Phase 3.** Rejected by the owner (2026-10-13): writing is where decisions get made, and references make writing provable, so they ship together and early.
- **A separate Send for Drafts on the emailed page, or none there.** Rejected by the owner (2026-10-13): a separate control adds a second path to the same act, and none would leave the fastest place people decide outside the Draft and its measures.
- **The assistant deciding.** Not taken, for section 2's reason.
- **A classifier as auto mode**, as the Claude app's Auto is. Rejected: a model judging a model's act is neither deterministic nor provable. Auto here matches each act in code against a permission rule a named person wrote and a second confirmed, inside an Envelope the Process author wrote, and the record names both.
- **One key, the permission rule alone.** Not taken: the Process author, who answers for the rules a Case runs under, must name what an Agent may do there, and two keys held by different people catch drift in either.
- **An Agent's act recorded as its Sponsor's or confirmer's.** Rejected: a false record. The assistant is attributed to the person because the person asked in that turn; an Agent acts on its own schedule.
- **Verbatim prompts in Runs.** Rejected: they store outsiders' text in the record, and references and hashes rebuild what was read without it.
- **Memoranda as Forms with rich-text fields.** Rejected by the owner (2026-10-13) in favour of Documents with kept revisions, which reuse Versions, hashing, staleness, and the Audit package.
- **The fixed rule as a new satisfaction kind.** Not taken: `satisfiedBy` counts Decisions, and the rule makes one.

## Consequences

- The product competes on how decisions get made, with proof, not on storing them. It does not try to out-build agent runtimes or editors; it competes where an Agent or a page is bound to a Requirement.
- The rules layer is the first build of the MCP release, and the workspace's first slice follows it. Phase 2 grows by both, which pushes Teams, Slack, and the Power Platform connector later; the portal and the Organization tree keep their places.
- Permission rules are data the service reads on every assistant, client, and Agent write, stored and versioned, with tests: a lower layer cannot loosen, deny wins, a rule that cannot be read fails closed, and tier 4 stays a person's act for the assistant and outside clients under every combination.
- The registry carries `assistant` and `agent` on every contract, and OpenAPI and the MCP tool list carry `assistant` as an extension. MCP annotations stay accurate (`readOnlyHint` on reads, `destructiveHint` on every removal) as a courtesy, not a control.
- `drafts`, `permission_rules`, and the append-only Agent act row join the data model with their row-level policies and tests. The case history, Attribute values, Comments, Evidence, Files, and Form responses gain `draft_id` where a sent Draft wrote them.
- REST OAuth clients meet the same Drafts as MCP clients; API tokens are unchanged. A review or approval asked for over MCP or REST becomes a Draft the person confirms, where the spec had a pending Decision.
- Agents may approve. The record carries its proof from the first migration, the Audit package grows, and Evidence bytes in the package become a gate for any Agent judgement.
- Confirming from the emailed page in one press makes stamping easier. Section 4's measures show it per Process, and the blind sample keeps a person's own judgement in the count.
- Small Organizations with one administrator, and those with few Cases of a kind, get Drafts and measures but not auto: they cannot meet the floor or the bound.
- A buyer who wants an outside agent, such as a person's Claude Code or an agency's own, to approve is not served until an attested manifest exists (section 2).
- Injection is the sharpest risk, and the controls keep most outside material in people's hands, so auto reaches less than its name suggests until those controls can be safely loosened.
- An auditor may refuse an Agent's approval. Nothing acts on a judgement until the permission rule names the auditors who accepted it.
- The fixed rule serves every profile with no model, and changes the definition schema, the engine's evaluation and verification, the case model's authorities, the Audit package, and the glossary's System Actor.
- Until each build package rewrites its specification, these still describe the earlier line, and this record governs where they disagree: [Process definition](../process-definition.md) (the `{ agent }` assignment, the `non-human-judgement` finding, the count of distinct deciders, and `satisfiedWhen`); [Tenancy and authorization](../tenancy-and-authorization.md) (Agent grants and the Draft row policy); [API and MCP surface](../api-surface.md) (the safety tiers, the new operations, `run-agent`, and the registry fields); [Case model](../case-model.md) (an Agent's authority and the fixed rule's); [Audit package](../audit-package.md) (its new sections); [Data model](../data-model.md) (the new tables and the Draft's readers); [Deployment profiles](../deployment-profiles.md) (the Agent ceiling); [Client architecture](../client-architecture.md) (the decision panel and working text); and the code named in Context.
