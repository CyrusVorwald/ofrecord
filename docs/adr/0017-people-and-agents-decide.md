# ADR 0017: People and Agents decide under rules the record proves

**Status:** Accepted 2026-10-11. Restructured 2026-10-13: absorbs ADR 0020 (accepted 2026-10-13) and ADR 0018's rows for a person acting through a client or a card; the fixed rule moved to [ADR 0002](0002-pure-engine-verification-on-save.md), text completion's serving rules to [ADR 0009](0009-model-gateway.md), and the workspace to [ADR 0021](0021-the-workspace.md).

## Context

The owner decided (2026-10-11) that OfRecord gets an AI assistant, and that "wherever is sensitive, it drafts by default, not submits." Outside clients were to follow the same rules, so every surface behaves alike. On 2026-10-13 the owner went further. People and Agents can both do anything the product allows. An Agent proposes a Draft and a person confirms it, as Claude Code does. An Organization can add permission rules and turn on an auto mode in which Agents act without asking, within those rules. Decisions stay never optimistic (principle 4).

Three layers make the product under that direction, and OfRecord has one of them:

- **The record**, the proof: append-only history, pinned Policy versions and Evidence, and an Audit package that regenerates the same for the same instant ([ADR 0001](0001-dual-sources-of-truth.md); [Audit package](../audit-package.md), Determinism). Built.
- **The rules**, who and what may act and how: Drafts that wait for a person, and permission rules that act, draft, or deny, in layers and modes, after Claude Code. This record. Not built.
- **The workspace**, where people and Agents think, write, find, and link ([ADR 0021](0021-the-workspace.md)).

Each layer alone fails. Obsidian has no identity, permissions, or record, and its links resolve to the current file and cannot pin a version. Claude Code leaves no record an auditor accepts. A record with nothing upstream is a filing cabinet that any agent platform can imitate with a log. Together they are defensible, because proof is what lets an Organization hand work to an Agent.

The doctrine said no model-written text reaches a person. An assistant that drafts a comment or a reason cannot keep that rule as written, and an Agent's Decision cannot be proved without its reason, so the rule is narrowed (section 7).

Every tier is defined ([API and MCP surface](../api-surface.md), Safety tiers), but tier 2 holds both "set a value" and "share a case with another organization", and the owner's "sensitive" line runs through the middle of it. Over MCP, confirmation is left to the client: the MCP specification puts every human-in-the-loop duty on the client and says MCP "cannot enforce these security principles at the protocol level". The Claude app, driven live, shows what that means. Its default permission mode is Auto, in which a classifier, not a person, checks each connector call and runs those it judges lower-risk; the connector directory's rule that destructive tools always prompt is assured only in Manual mode. "Always allow" is one click on the prompt and holds for the whole account. A tool call over MCP is never proof that a person reviewed it.

Until 2026-10-13 the documents said an Agent only reads, and the code still refuses one: the engine's `decideRefusal` refuses any non-person on a review or approval (`packages/engine/src/evaluate/actions.ts`), and the registry's `execute` refuses a non-person on any `personOnly` operation (`packages/service/src/registry/execute.ts`). The schema already admits an Actor of kind `agent` (`packages/db/src/schema/tenancy.ts`). Drafts, permission rules, and Agents are not built.

Evidence, outside the repository unless named:

- `~/dev/research/assistant/agent-approval-patterns.md` (2026-10-11): Linear's in-app agent driven live (it creates, comments, and deletes, in bulk too, with no confirmation; its comments read "cyrus via Linear agent", with `botActor` and `onBehalfOf` in the API; its `Draft` keeps the generated text in `generationMetadata.generatedContent`; a sent draft reads as the person's alone); the Claude app's per-tool "Always allow", "Needs approval", and "Blocked" (https://support.claude.com/en/articles/11176164-use-connectors); the MCP specification 2026-07-28, its annotations "untrusted unless they come from trusted servers" and URL-mode elicitation (https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation); Stripe's MCP, where a refund waits for a person's Approve on Stripe's own page and expires after 24 hours (https://docs.stripe.com/mcp); GitHub's coding agent, which opens a draft pull request a person merges; OpenAI's Apps SDK rule that "being able to undo an action does not, by itself, justify" calling it safe; and the prompt injection record (Willison's lethal trifecta, the GitHub MCP and Supabase MCP leaks, Salesforce ForcedLeak, OWASP LLM06).
- `~/dev/research/claude/areas/15-ai-assistant.md` (2026-10-11), Claude desktop 2.31226.1 driven live, with its client code read: Auto is the default mode, a classifier run on every call ("Claude checks each tool call for risky actions and prompt injection before executing"); every read-only connector tool defaults to "Always allow" and every write to "Needs approval", all 24 Gmail writes alike, so "Create draft email" and "Send email message" carry the same default and the same prompt, and a real draft exists only if the server makes one; the approval card offers Decline, Allow once, and Always allow, with no reason field, after which the model gets one fixed sentence; and an Organization's "Restrict to Ask" on a tool still asks in "Skip all approvals" mode (from code; the Organization screens were not reachable on a personal account). Whether a "Needs approval" write still prompts in Auto was not tested live, since it needed a real write.
- `~/dev/research/attio/attio-teardown.md`, verified live: Ask Attio's writes wait on the server as proposals the person edits in a card, unticking fields and changing values, with the edits stored beside the model's input and the agent told what changed; anything that speaks for a person is a draft; its MCP has no email tools; its unattended workflow agents get read-only tools. Its gaps: after an approved edit the history reads only "Cyrus Vorwald changed Description", with no channel; preconditions are checked only after approval (an email composer was offered with no mailbox connected); Deny takes a reason in the API that the screen never sends; and any client may register anonymously, with one `mcp` scope and no administrator's list of clients.
- `~/dev/research/granola/` (2026-10-11), Granola 7.637.0 driven live with its client code read (`README.md`, `areas/15-ai-assistant.md`, `flows/ai-edit-generated-text.md`, `flows/ai-ask-assistant.md`, and the Granola section of `~/dev/research/takeaways/ofrecord.md`). Granola shows who wrote a line by its colour alone, and works that out again from the current text each time: a paragraph whose text equals a line the model produced is grey, any other is the person's. Adding one word to a model paragraph turns all of it the person's, undoing the word turns it back, and nothing records that the person touched it. Its chat citations are found again by matching their quoted text, never by an id: one cited two lines of the model's own summary as its source, shown under the person's name, and clicking it found nothing. What it does well: the person's raw notes stay untouched beside every version the model makes.
- Claude Code's documentation (https://code.claude.com/docs/en/permissions, https://code.claude.com/docs/en/settings) and its public repository, read-only at `~/dev/claude-code`: the presets `examples/settings/settings-strict.json`, `settings-lax.json`, `settings-hipaa.json`, and `settings-bash-sandbox.json`, the managed policy `examples/mdm/managed-settings.json`, the hook `examples/hooks/bash_command_validator_example.py`, and the permission fixes in `CHANGELOG.md`.
- The Obsidian teardown (`~/dev/research/obsidian/`, desktop 1.14.4, mapped 2026-10-11), its takeaways for OfRecord re-judged on 2026-10-12, and the strategy reading of 2026-10-13 (`ofrecord-decision-workspace.md`), which maps Obsidian's flows, Claude Code's permission model, and these documents against the owner's direction.
- In this repository: `docs/research/build-brief.md`, section 3a, and [API and MCP surface](../api-surface.md), Safety tiers and MCP.

## Decision

### 1. The server decides; a client's prompt is a courtesy

Every rule below is enforced in the service, by the operation and by who can see its effect, whatever the client, the model, or the tool annotations say. This is what Stripe, OpenAI's Apps SDK ("servers must still enforce their own authorization"), and OWASP LLM06 do, and the only choice open, since the MCP specification leaves confirmation to clients the product does not control. Claude makes the point plainly: it gives "Create draft email" and "Send email message" the same default and the same prompt, so to the client drafting and sending are one act, and a Draft is real only because the server holds it. Outside MCP and REST OAuth clients bring their own model, which the profile does not govern; that is why their writes are held to the server's rules.

### 2. Who acts, and as whom

Each of these acts in exactly one way, and the record names which.

| Who acts | Recorded as | What it may do by itself |
|---|---|---|
| A person in OfRecord's own pages | themselves | anything their Roles allow; no permission rule applies to them |
| A person through a first-party surface: a button OfRecord drew on a Teams or Slack card, or the emailed page | the person, on that surface's channel | their own decision, as on the emailed page; the tiers do not apply to the press |
| The assistant | the Member who asked, on the assistant's channel | what the tiers (section 3) and that Member's rules (section 9) allow; never a judgement |
| An outside client: a person's Claude Code, an agency's own agent, any MCP client or OAuth client acting over REST, on the Organization's list | the Member who connected it, on the client's channel | the same as the assistant; never a judgement, by any rule or mode |
| An Agent OfRecord runs | its own Actor, on its own channel | what the two keys allow, judgements included (sections 10 to 14); never a waiver or an override |
| An App | its own App Actor | what [ADR 0018](0018-integrations-and-the-extension-platform.md), section 1, App authority, allows |
| An API token | as [Tenancy and authorization](../tenancy-and-authorization.md), Actors, says | as that specification says; never a review or approval |
| The System | the System Actor | what [ADR 0011](0011-public-registries.md) allows |
| The Check Actor | its own Actor | what [DECISIONS.md](../../DECISIONS.md), the entry on the Check Actor, allows |
| A fixed rule | the System records its Decision | what [ADR 0002](0002-pure-engine-verification-on-save.md), section 7, allows |

This keeps the security row "Non-human Actor decides a review or approval outside the rules a person wrote" ([Security](../security.md)) true by construction, and follows GitHub Apps, Linear's `actor=app`, and Microsoft's line between application and delegated permissions.

**The assistant.** OfRecord has an assistant that helps a person with anything the API reaches (owner, 2026-10-11). It acts through the same registry operations and MCP tools as any outside client, as the person who asked, with no private back door, under the one-registry rule of [ADR 0004](0004-modular-monolith-on-postgres.md), section 6. The assistant is not an Actor. It calls the registry's operations with the person's own credential, so row-level security ([ADR 0008](0008-authorization-in-row-level-security.md)), Roles, separation of duties, and the engine's checks ([ADR 0002](0002-pure-engine-verification-on-save.md)) apply to it exactly as to the person, and what it does directly is the person's act. It works only while a person is in a turn, and makes Drafts for no one but that person. It never decides a judgement, by any rule or mode: it is not an Actor, and a judgement from it is only ever a Draft (section 3). It calls text completion through the model port as [ADR 0009](0009-model-gateway.md), section 2, serves it, and a profile with no text adapter has no assistant ([ADR 0005](0005-agency-boundary-delivery.md), section 7). The conversation is the person's own, kept for them, and never part of a Case or an Audit package; the tool calls it made are its work log, and the record needs nothing more, since every write names its channel.

**Outside clients.** Outside MCP clients, and OAuth clients acting as a Member over REST, follow the same draft rules as the assistant (owner, 2026-10-11), since an agent calls REST as easily as MCP and every surface should behave alike. Wherever this record says "an MCP client" of a rule, the same holds for a REST OAuth client. API tokens are unchanged. An outside client acts as the Member who connected it, and never decides a judgement by a rule or a mode, whatever its Member could do (owner, 2026-10-13). OfRecord sees what it served the client and not what the client's model weighed, so the act would not be provable. It drafts, and its Member confirms. A later record may admit an attested run manifest, in which the client declares its inputs by reference and hash, its model, and its tools, signed with a key the Organization registered; the record would then mark those reads as declared, never as observed (the words are [DECISIONS.md](../../DECISIONS.md)'s). An assistant or agent acting through a chat platform, such as Slack's own AI calling OfRecord's MCP endpoint or a Copilot agent in Teams, is an outside client on channel `mcp:<client>` or `api:<client>`, never a card press.

**A press on a card.** A person pressing a button OfRecord drew on a Teams or Slack card acts in their own right, as on the emailed page, on channel `teams` or `slack`. The press is not an assistant act or an MCP act, and the tiers do not apply to it. What a card may decide, and how it is drawn and recorded, is [ADR 0018](0018-integrations-and-the-extension-platform.md)'s, section 4. A card's decision buttons may confirm an open Draft (section 5).

### 3. The tiers: what the assistant and outside clients may do by themselves

The registry gains one field per contract, `assistant`, saying whether the assistant and outside clients act on it directly, draft it, or leave it to the person. A test holds every contract to one value, every tier 3 operation to drafting, and every tier 4 operation to the person. This follows Linear's split of direct acts and drafts, made stricter where Linear confirms nothing. Beside it, a field `agent` says which of three applies to an Agent: never, draft only, or allowed inside an Envelope (section 11). A test holds it, as it holds `assistant`. The values of both fields are [DECISIONS.md](../../DECISIONS.md)'s, and [API and MCP surface](../api-surface.md), Safety tiers, lists each tier's operations.

- **Tier 1** acts.
- **Tier 2 splits in two.** 2a writes are internal, structured, and reversible: they act directly, the history saying they were done through the assistant or naming the client, with Undo in the assistant and in the toast ([ADR 0003](0003-two-class-write-model.md), section 5). 2b writes are sensitive, and are drafted.
- **Tier 3**, the non-judgement commands, is drafted by default.
- **Tier 4**, a judgement, is only ever a Draft, which a person confirms (section 5) in the engine's words; an Organization setting can stop an outside client drafting one at all ([DECISIONS.md](../../DECISIONS.md), the entry on deciding a review or approval over MCP).

For Agents OfRecord runs, tiers 3 and 4 follow the two keys instead (section 11). Nothing changes for the assistant or outside clients.

A 2a write becomes a Draft when the service, before writing, finds that it would do any of the four things that make a write sensitive:

- **It reaches someone outside the Organization**: the value, file, or Case it writes is one a Share or an External Participant can read, or it opens an Assignment that asks an External Participant.
- **It cannot be undone**: its preview supersedes a Decision or sends one back for reconfirmation, as a fact change or a new Version under the impact policy can. Undo does not bring back a Decision's standing, and OpenAI's rule holds that undo alone does not make an act safe.
- **It carries model-written text**: a text Attribute value, a Form response's text field, or a name the model composed. In the assistant, a value the person typed in that turn word for word, or one copied unchanged from a value the turn read, is the person's; anything else is the model's. Over MCP or REST the server cannot see the person's words, so every free-text value is drafted. The rule is the same in both places; only what the server can prove differs.
- **The turn read text from outside the Organization** (section 8) and the write is one outsiders can see.

The reasons a Draft records for being drafted are [DECISIONS.md](../../DECISIONS.md)'s.

### 4. The Draft

A Draft is an act prepared for a person to confirm: an operation from the registry and its input, held on the server, changing nothing on the record until it is confirmed. It follows Linear's `Draft`, Ask Attio's server-side proposal, Stripe's approval page, and GitHub's draft pull request. Its fields are the [data model](../data-model.md)'s.

**How one is made.** No tool makes Drafts. The assistant or the client calls the operation itself, `create-share` or `decide`, and the service answers with a Draft instead of running it, so "it can do anything the API can do" stays true with no special cases. Making a Draft runs the operation's own permission and precondition checks and its preview now, as a dry run: a Draft the person could not send is refused at once with the operation's own refusal, so the person is never offered a send that cannot work (Attio's gap). Otherwise the answer carries the Draft's id, the registry's confirmation text, the preview's difference, and its link.

**Who it is for.**

- The assistant's and an outside client's Draft is private to its owner, the Member it acts for, as Linear's are: a colleague never sends another's Draft, and delegation covers absence.
- An Agent's Draft is addressed to the people the Requirement asks, any one of whom may confirm it. When the Agent alone is asked, it goes to the Requirement's escalation, then the Sponsor, then the administrators, skipping anyone the engine would bar. Only those people read it, by a row policy of its own. An Agent reads as itself, so its Draft cites only what every person it is addressed to may read, checked when it is made and when it is opened; anything else shows as unavailable, as section 8 says.
- A permission rule's Draft goes as the floor says (section 12).

**How a proposed decision shows.** A Draft of a decision shows as the ordinary decision: the Evidence and the engine's consequence first, and the proposed Outcome and reason below them, labelled as the Agent's, the assistant's, or the client's, and citing by id. The person decides; the record keeps the Draft beside the Decision. A judgement's panel shows no summary or recommendation the assistant wrote.

**Staleness**, in place of Stripe's 24-hour expiry. No Draft expires on a timer, a tier 4 Draft included, since an approval queue spans weekends (owner, 2026-10-11). A Draft against a Case is stale once the Case's version has passed its base, whether before its page opened or while it is open. The page then says so, with the sentences of what changed (the 409 `changes`), and sending needs the person to review it again, which moves the base to now and shows the new confirmation. A command's send against a moved Case would answer 409 anyway; staleness says it before the person presses. Staleness is derived, never stored, and its words are [DECISIONS.md](../../DECISIONS.md)'s. A Draft about no Case never goes stale and is checked again on send.

**Discarding** is recorded, not erased: the row stays, with who discarded it and when. It takes an optional reason, never a required one, since principle 11 asks a reason only on Return and Reject. Claude's Decline has no reason field and its model gets one fixed sentence, then waits; Attio's API takes a reason its screen never sends.

**What the drafter learns.** When the person edited the Draft, the assistant's next turn reads what changed, as Ask Attio tells its agent; over MCP, the client's retry answers the same. A discard's reason goes to the assistant's next turn, so "no, the vendor is wrong" teaches the conversation, and an MCP client's retry is answered with it. An Agent's next Run reads what the person changed, or why they discarded (section 10). With no reason given, the assistant is told only that the person discarded the Draft.

### 5. Confirming a Draft

Only a person confirms a Draft, in their own web session, from their own emailed link, or on their own card. An Agent never confirms one, its own or another's. No OAuth token, MCP client, or API token can send a Draft.

**Sending.** `send-draft` runs the ordinary operation as the person, with its confirmation, its checks again at that moment, and `expected_version` set to the Draft's base. Tier 4 and the access writes always confirm on the page. An approval binds to one request: `send-draft` sends the Draft and the input the page showed, and a changed input is refused, as Claude Code's changelog fixed a repeated reply id that approved a different prompt.

**From anywhere a person already decides** (owner, 2026-10-13). The emailed page's decision buttons and a Teams or Slack card carry the id of any open Draft on that Assignment that the person may confirm, from an Agent, the assistant, or an outside client. The press sends the Outcome and reason the page shows. If they equal the Draft's, the Draft is confirmed as is; if the person changed them, it is confirmed after edits; if the Case moved since the Draft was made, the page shows the Case as it now stands, the press records the person's own Decision, and the Draft becomes superseded. It adds no authority, since the person can decide there already, and there is no separate Send.

**Sending in the conversation.** An Organization setting may let the in-app assistant offer Send for a 2b or tier 3 Draft inside its own panel, which is OfRecord's page with the server's confirmation text. It never does so for tier 4, the access writes, a Draft made after reading outside text, or any outside client, and no setting lets an MCP or REST client send a Draft. The setting's name and default are [DECISIONS.md](../../DECISIONS.md)'s, and [client architecture](../client-architecture.md), Drafts, says when it comes.

### 6. What the record keeps of each act

**A channel on every write.** Every write records its Actor and its channel wherever it records an Actor: the Case history, an Attribute value, a Comment, Evidence, a File, a Form response, and the audit log. The Actor is who acted, the person for the assistant and for an outside client; the channel names the means ([glossary](../glossary.md), Channel; [ADR 0011](0011-public-registries.md) says which channel the System writes on). This is Linear's "on behalf of" and "via" in OfRecord's model, where the Actor is already the person. Attio records the person alone and cannot say which values its AI proposed. `on_behalf_of_actor_id` keeps its meaning, delegation, so a delegate deciding for a delegator through the assistant records all three.

**A sent Draft is the person's act.** Its sentence is the person's, since they adopted it, as Linear, Gmail, and GitHub treat a sent draft. It is recorded on the channel it was sent from, together with the channel that drafted it. The provenance shows in the entry's detail, one click away, as principle 9 asks of every audit surface: readers of the Case can learn that an act was drafted, never mistake a direct act for a reviewed one, and auditability stays the substrate. The sentences are [DECISIONS.md](../../DECISIONS.md)'s.

**Each row names its Draft.** The entry or row a sent Draft recorded names the Draft, who drafted it, whether the person changed it, and the hash of the original input. The [data model](../data-model.md) names the fields, the hash among them, and every table that carries them.

**Three texts, kept apart.** The original stays in the Draft, with the person's own words when they gave any: a Draft made from text the person typed, such as a rough reason the assistant was asked to improve, keeps that text beside the model's version, as Granola keeps the raw notes beside every version its model writes. The sent text, the model's original, and the person's own words are three things, and none overwrites another. Those the Draft is for read them, and an Organization administrator reads them only through an audit view of the Draft whose every opening is recorded in the audit log with who opened it and when (owner, 2026-10-11). No one else reads them, and no other surface shows them.

**Provenance is stored, never worked out from the text.** The Draft keeps, per passage, the text the model wrote and what the person changed, as character ranges of the text as it stands, so the label, the audit view, and "edited" in the record all read the same stored spans. Matching the current text against the model's output, as Granola does, forgets an edit once it is undone and cannot show a passage that is part each. How a label reads is [client architecture](../client-architecture.md)'s, Drafts.

**The Audit package** prints each entry's, Decision's, Evidence item's, and Attribute row's channel, and for a sent Draft who drafted it and who sent it, whether it was edited, the Draft's id, and the hash of the original input. It never prints the model's original text: the package's File reaches the requester and every Member who reads the Case, and section 7 keeps model text out of it. The hash lets an auditor match a copy the Organization produces. The package also gives every Draft's fate and an Agent's own reason, labelled ([Audit package](../audit-package.md), PDF sections).

### 7. Text a model wrote

Until a person adopts it, text a model wrote reaches people only labelled, and only where this section says. It enters the record only when a person adopts it, with one exception: an Agent's reason for its own Decision.

- **Where it shows.** The assistant's text reaches only the person who asked, labelled as the assistant's, in the assistant and in that person's Drafts. The Outcome and reason a Draft proposes show, labelled as the Agent's, the assistant's, or the client's, to the people the Draft is for, wherever they may confirm it: in OfRecord, on the emailed page, and on a card.
- **When it enters the record.** Only when a person sends it, and the record keeps where it came from (section 6). A Draft a person confirmed records the person's sent text, with the original kept by hash. After sending, the text is the person's and carries no label where people read it, as Gmail treats a draft its user sent: the person adopted it.
- **An Agent's own Decision.** An Agent's Decision always carries its reason, whatever its Outcome. An Agent's own Decision, which no person adopted, prints its reason in the Audit package labelled as the Agent's, since a Decision without its reason cannot be proved, and its reason stays labelled as the Agent's wherever it shows.
- **Never.** Otherwise model text never appears in an Audit package or an email as the model wrote it. A notice carries no text a model wrote that a person did not send, and a notice to an External Participant carries no text an Agent wrote. An emailed page and a card carry none either, but for a Draft's labelled proposal shown to the people the Draft is for. Model text is never shown as fact without a person adopting it, and a Check's value still prints as parsed ([ADR 0009](0009-model-gateway.md), section 2).
- **Telling people outside.** People outside the Organization are not told by default that a sent text was drafted with AI (owner, 2026-10-11). An Organization setting adds one line under such text wherever someone outside the Organization reads it, in a Share, an External Participant's view, a notice, or an emailed page. Intercom makes the same choice a switch, and some agencies' rules may require it. Whatever the setting, the record keeps the provenance (section 6). The setting's name, its default, and the line are [DECISIONS.md](../../DECISIONS.md)'s.

The product side of an Agent's reason is principle 11 ([product principles](../product-principles.md)).

### 8. Injection defenses

**Outside text** is text written outside the Organization: an External Participant's comment or answer, an emailed page's comment, text extracted from a document from outside, a value set on channel `portal` or `email` or by a public registry (`fac`, [ADR 0011](0011-public-registries.md)), and a Check answer that read any of these. Every tool result returns it in its own field with its source, author, and Organization, never mixed into the result's prose, and tool descriptions hold no instructions (Anthropic's guidance, Microsoft's spotlighting).

- **After reading outside text, anything outsiders can see is drafted.** The service tracks, per assistant turn, whether the turn has read outside text; from then on every write whose result someone outside the Organization can see is a Draft whatever its class, marked as drafted after outside text, and the assistant may not offer to send it in the conversation. Over MCP or REST the server cannot see the client's context, so the rule there is the audience rule of 2b, which already drafts every write outsiders can see. This closes the Supabase and ForcedLeak shape, where the way out was an ordinary write. The mark is [DECISIONS.md](../../DECISIONS.md)'s.
- **A Run that read outside text is tainted.** It drafts every write the rule above drafts, and its Draft says it read outside text. It makes no Decision by itself; a Process version may allow it for a named Requirement, only under a permission rule a second person confirmed, and the record says so (owner, 2026-10-13; the mark is [DECISIONS.md](../../DECISIONS.md)'s). This keeps vendor quotes, subrecipient reports, and audit results in people's hands; auto reaches values people typed and judgements over the Organization's own text.
- **An External Participant's mention of an Agent** is outside text: the Agent reads it and labels it, and never obeys it.
- **The steering probe is a tripwire** for an Agent ([Assisted submission](../assisted-submission.md), Adversarial input): a hit forces a Draft, and a miss proves nothing.
- **No remote images.** The assistant and the Draft page load no remote image, unfurl no link, and show every link's full address; only OfRecord's own addresses open without a warning (Microsoft's fix for EchoLeak).
- **Summaries cite their evidence.** A summary the assistant writes links each claim to the Evidence item, value, or history entry it draws on, and marks what came from the requester.
- **A citation is an id, never matched text.** A citation names what it cites by id: an Evidence item and its Version, with the span where it has one, a history entry, a value, or a Comment; or a Policy version span, an Evidence Version span, or a Decision ([ADR 0021](0021-the-workspace.md), section 2, pins each to its version and lists what cites it). It is never found again by searching for its quoted text. A citation the assistant makes never cites text a model wrote, the assistant's own earlier answers and summaries included; such a citation is refused when the answer is made. Its card shows the source's kind, author, and time from the cited row, not from the model. A citation whose id no longer resolves, or that the reader cannot read, shows as unavailable, never as a quote; the words are [DECISIONS.md](../../DECISIONS.md)'s. Granola re-finds its citations by text, and one quoted the model's own summary under a person's name and then led nowhere.

### 9. Permission rules, layers, and modes

The owner asked (2026-10-11) that the assistant's and outside clients' permissions follow Claude Code's model.

**Rules.** A rule has an effect, to act, to draft, or to deny (Claude Code's allow, ask, and deny), an operation (a registry name, a group, or every operation), and an optional scope: Projects, Processes by slug, clients, Agents, and input fields by name. The tiers of section 3 are the built-in rule set: the registry's fields and the findings that draft a 2a write. Every applicable rule is read and the strictest effect wins, deny before draft before act, as Claude Code's deny wins wherever it is written. An App's Scopes take the same shape ([ADR 0018](0018-integrations-and-the-extension-platform.md), section 1). The effects' identifiers are [DECISIONS.md](../../DECISIONS.md)'s.

**Layers.** Organization policy, written under `org.manage`, is the managed layer: nothing below it overrides it. Then the Project, under `project.manage`. Then the person's own preferences. A lower layer may only tighten what the layer above allows; a rule that would loosen is refused when saved, in a sentence naming what the layer above set ([DECISIONS.md](../../DECISIONS.md)). The Claude app holds the same order: an Organization's "Restrict to Ask" on a tool still asks when the person has chosen "Skip all approvals" (from its client code), so the ceiling above beats the bypass below.

**What may loosen.** For the assistant and outside clients, Organization policy alone may loosen a built-in, and only one kind: a 2b write drafted because it removes something or cannot be taken back, such as `delete-view`, may be set to act. The owner decided (2026-10-11) that no other 2b write may be loosened for now. Nothing loosens a write that reaches outside, changes access, carries model text, or follows outside text, nor a tier 3 command, and no layer makes tier 4 anything but a person's act. For Agents OfRecord runs, the two keys (section 11) and the floor (section 12) govern instead.

**Modes**, each set per channel (the assistant, MCP clients, REST OAuth clients) at any layer, the lower only tightening. One refuses every write, like Claude Code's plan mode and Linear's `/mcp/readonly`. One drafts every write, as Ask Attio does. The default applies the tiers of section 3: Claude Code's accept-edits mode, which acts on edits inside the working directory and asks for the rest, is this mode already, since internal, structured, reversible writes act and the rest are drafted. The modes' identifiers are [DECISIONS.md](../../DECISIONS.md)'s.

**No channel has a mode that bypasses the tiers.** Nothing a channel can set answers to Claude Code's `bypassPermissions` or its classifier-run auto mode, or to the Claude app's Auto, its default, where a classifier approves connector calls. Every preset in Claude Code's repository, the lax one and the one-line managed file included, turns bypass off (`disableBypassPermissionsMode`), and the regulated buyers OfRecord sells to are the HIPAA preset's audience.

**Agent modes.** An Agent OfRecord runs has two modes more, which are never a channel's. In one, an Organization permission rule may let a named Agent act on named operations. In auto, inside the Envelope (section 11), the default is to act. A person's or a Project's layer may only lower an Agent's mode. Auto is permission rules evaluated in code against registry names and structured fields, and is never a classifier, since a model judging a model's act is neither deterministic nor provable. Deny still beats draft, and draft beats act.

**Clients.** The Organization's list of OAuth clients, for MCP clients and REST OAuth clients alike, is a rule layer too: a client not on it gets no token, a rule may name a client ("Claude may read only"), and revoking a client ends every token it holds. Attio has no such list: any client registers anonymously under one scope. Where the Organization's identity provider supports it, the provider grants a client access for its people (the identity assertion grant, ID-JAG), so an administrator governs MCP clients where they govern every other app, and each person need not approve each client. [Open question 6](../../OPEN_QUESTIONS.md) still settles who the authorization server is. In the first release only a Member may connect a client; an External Participant cannot (owner, 2026-10-11). Were one to, the Organization's own content would be the outside text and the rule of section 8 would turn around, so allowing it needs its own decision.

**What decided each act is recorded.** Every direct act, every Draft, and every Agent act names the rule that decided it, by its layer, id, and version, in the history entry's detail, the Draft, and the audit log, as Claude Code records a `tool_decision` for each answer. The layers' identifiers are [DECISIONS.md](../../DECISIONS.md)'s.

**Lessons taken from Claude Code's changelog.**

- **Match names, never parse text.** Most of its permission fixes are rules that missed a shell command written another way, behind a variable, a prefix, a wildcard, or a nested script (`CHANGELOG.md`: the `BASH_ARGV0`, `rg` wildcard, zsh variable, `TZ=` prefix, and `bash -c` fixes). OfRecord's rules match registry names and structured fields from a closed list, so that class of bypass does not exist.
- **Fail closed.** A rule that cannot be read matches nothing when it allows and still binds when it denies (the fixes for a rule holding a NUL byte, an uncompilable pattern, a mistyped lock value, and a policy block with one bad value); a check that cannot run blocks the act (the fix for hooks skipped when matching failed).
- **Nothing approves itself.** A tool's description, a client, or a Draft cannot carry its own approval (the fixes for plugins and skills pre-approving their tools under managed-only rules). Tool descriptions come from the registry under code review.

**No Organization hooks.** Claude Code lets an organization run its own program before a tool runs. OfRecord takes no such call now: it would put an outside service in the path of every write, against each profile's allowed-service list ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md), section 5) and the request's time limit, and the deterministic places for an Organization's own logic already exist, the Process definition and its Checks before, Webhooks after. It is weighed again if an Organization brings a check rules cannot state.

### 10. The Agent

An Agent OfRecord runs acts as its own Actor and may do anything the product allows (owner, 2026-10-13). It may draft anything its tools reach but waiving and overriding, and may act by itself on whatever the two keys allow (section 11), reviews and approvals included.

- **Identity.** An Actor of kind `agent`, with its own grants, as the Check Actor has, writing on its own channel ([glossary](../glossary.md), Channel). The record never shows an Agent's act as a person's, neither its Sponsor's nor its confirmer's.
- **Versions.** A version fixes the Agent's goal, instructions, tools, pinned model, and the code that assembles its inputs from references. Any change saves a new version, which starts able to draft only, and its track record starts again.
- **Sponsor.** An active Member, the Sponsor, answers for the Agent. Its permissions are its tools intersected with its Sponsor's live grants, as an API token's are. If the Sponsor loses that authority, the Agent is suspended (section 12) and an Assignment goes to the administrators.
- **Budget.** Limits per Run and per day, which the [data model](../data-model.md) lists. At a limit the Run pauses and the Sponsor is asked.
- **Assignment.** An assignment policy may name an Agent on any Requirement kind, and the Case says whom it waits on, an Agent by its name. Verification's finding on a judgement asked of a non-human covers Apps and Automations, never an Agent ([DECISIONS.md](../../DECISIONS.md), the entry on `non-human-judgement`).
- **Runs.** A Run wakes on an event, a deadline, a resolved Draft, or a Member's mention, and resumes from the Case as it stands and from the fate of its earlier Drafts, what the person changed or why they discarded. Nothing depends on a model's context surviving between Runs. The Run loop is built in house, with no agent framework, under [ADR 0007](0007-dependency-doctrine.md)'s doctrine (section 2).

### 11. Two keys: the Envelope and the permission rule

An Agent acts without a person's confirmation only when two independent keys both say it may. Either can refuse, and a refusal leaves a Draft.

- **The Envelope** is part of the Process version, written by its author and verified on save ([ADR 0002](0002-pure-engine-verification-on-save.md), section 8). It names the operations and Outcomes an Agent may perform on named Requirements, each with `when` tests and rule tables, the same pure tests as `appliesWhen`, so the pure engine evaluates it without a model ([ADR 0002](0002-pure-engine-verification-on-save.md), sections 1 and 3). The verification report names every Requirement an Agent may decide. A Process with no Envelope lets no Agent act by itself: this is the per-Process opt-in.
- **The permission rule** is section 9's, in its layers, under the Agent's mode.

**What an Agent drafts but never does by itself:** an operation that changes who is asked or the rules themselves, which no Envelope can name. That covers removing a Requirement, reassigning, taking from a pool, delegating, saving a definition or a Policy, and every setting, grant, permission rule, mode, and budget. An Agent may draft such a change for a person. The operations a test holds to drafting are [DECISIONS.md](../../DECISIONS.md)'s. **What an Agent never does at all:** waive a Requirement or override a veto, not even as a Draft (owner, 2026-10-13).

**A rule from a Draft.** An administrator may make a permission rule from a Draft, after seeing how many past Cases it would have reached. A rule is tried as a dry run, then against closed Cases read as of their decision times ([ADR 0001](0001-dual-sources-of-truth.md), section 5), saying how many it would have decided and where people decided otherwise. A person's repeated confirmations never become a rule by themselves.

### 12. The floor

No layer, rule, or mode loosens these, except where a line says how. Each is a check in the service.

- **An accountable Member.** Every permission rule, mode change, and Agent names an accountable Member. If that Member loses the authority, the rule, mode, or Agent is suspended until a current holder reaffirms it.
- **A judgement takes two people.** Letting an Agent act on a judgement takes a second person: one who may change the Organization's rules saves the permission rule, and a different one confirms it, receiving it as a Draft addressed to the others who may (owner, 2026-10-13). Its saver cannot confirm it.
- **Separation of duties** ([ADR 0002](0002-pure-engine-verification-on-save.md), section 6) counts the Agent, its Sponsor, and the rule's setter as deciders: an Agent never decides a Case any of them started or where `distinctFrom` bars any of them. Agents that share a Sponsor or a pinned model count as one decider toward a count of distinct deciders, so two such Agents never satisfy a Requirement that asks for two, since their errors are not independent.
- **A person confirms, and a person sets the rules.** An Agent never confirms a Draft (section 5), and never changes permission rules, modes, budgets, grants, or settings by itself (section 11).
- **Values a person stands behind.** An Agent's act rests only on values a person supplied or confirmed. A value an Agent itself wrote, if read for a Decision, makes the Decision a Draft.
- **Outside text.** A Run that read outside text makes no Decision by itself, but as section 8 allows.
- **Held Outcomes.** In the first release some Outcomes stay Drafts under every layer (owner, 2026-10-13), and [DECISIONS.md](../../DECISIONS.md) names them. Waiving and overriding are never an Agent's at all (section 11).
- **No proof, no act.** The act and its record commit together, in one transaction under the Case row lock ([ADR 0002](0002-pure-engine-verification-on-save.md), section 9), or neither does.
- **The profile's ceiling.** The deployment profile sets a ceiling for Agents, as it caps Checks. The operator sets it, and boundary shapes start it at its lowest. Its values are [DECISIONS.md](../../DECISIONS.md)'s, and what a boundary install keeps is [ADR 0005](0005-agency-boundary-delivery.md)'s.

### 13. The path to an Agent's approval

An Agent decides a review or approval by itself only after every one of these, in order:

1. The deployment profile's ceiling for Agents allows acting (section 12).
2. The Process author saves a version whose Envelope names the Requirement and the Outcomes (section 11). Its verification report says so.
3. The Agent proves itself there. It drafts, and its proposed Outcome is scored against the Outcome a person records blind at the same Case version, with a wrong approval and a wrong return counted apart, since a wrong approval may move money or access; that is how it differs from a Check. While it proves itself, its proposal is withheld from the people deciding in a blind sample, as a `decide` Check is sampled ([Assisted submission](../assisted-submission.md), Sampling), since the blind sample is the gate ([ADR 0009](0009-model-gateway.md), section 3). The bound and the sample rate are [DECISIONS.md](../../DECISIONS.md)'s.
4. The permission rule is tried (section 11).
5. One administrator saves the permission rule and a second confirms it (section 12). The rule names the customer's auditors who accepted Agent decisions on that Process, and when (owner, 2026-10-13), and the record keeps both administrators and the auditors' names.

An Agent whose agreement falls is dropped back to drafting, and its Sponsor is asked.

### 14. What the record keeps of an Agent's act

Every Agent act writes one row in the act's own transaction, append-only by grants as the history is ([ADR 0001](0001-dual-sources-of-truth.md), section 4). The history entry, Decision, Evidence, Attribute value, or Comment the act wrote points to it, as each row a sent Draft wrote points to the Draft (section 6). Its fields are the [data model](../data-model.md)'s; the engine renders each act as a sentence ([case model](../case-model.md), Decisions), and the [Audit package](../audit-package.md) prints it.

The row keeps references and hashes, never verbatim prompts: verbatim prompts would store outsiders' text, and the references let an auditor rebuild what was read.

Evidence bytes in the Audit package come before any Agent decides a judgement by itself, since an auditor must be able to see what the Agent read ([Audit package](../audit-package.md), Inputs).

When a fact or an Evidence Version an Agent's own Decision read changes, the Decision reopens for people as [ADR 0002](0002-pure-engine-verification-on-save.md), section 5, says.

## Alternatives considered

- **Keep the rule: structured-only AI, rejected.** The assistant could set values and never write prose. It would refuse the help the owner asked for at the commonest asks, a comment, a reason, a reply to a subrecipient, and push people to paste model text from another tool, where nothing records it.
- **Model text in the record freely, rejected.** Linear's agent posts comments as "cyrus via Linear agent". In an evidentiary record, text no person adopted would read as someone's account, would reach auditors and outside parties, and would carry injected instructions straight out.
- **Confirmation in the client only, as Attio's MCP and Linear do, rejected.** The specification makes it the client's duty, the client may "Always allow", Claude's default Auto mode lets a classifier approve, and the product would be the weakest client's equal.
- **Every write marked destructive, as Attio's MCP does, rejected.** Attio's live tool list (`~/dev/research/attio/raw/mcp-tools-list.json`) marks its 25 reads `readOnlyHint` and all 16 writes `destructiveHint`, the plain creates among them (`create-record`, `create-note`, `create-comment`), so that every write makes the client ask; the annotation then cannot tell a comment from a removal, and a client told "Always allow" asks nothing. OfRecord annotates honestly, `destructiveHint` only on the operations [API and MCP surface](../api-surface.md) lists as ending or removing something, and enforces the tiers and Drafts on the server (section 1).
- **"Always allow" for writes, rejected.** Approval remembered per tool is the setting under which the GitHub MCP leak happened, and in the Claude app "Always allow" is one click on the prompt and holds for the whole account; a remembered yes is no review.
- **Every write a proposal, as Ask Attio does, rejected for 2a.** It is safest, but it makes the assistant slower than doing the act by hand for reversible internal values, and Undo, with the history saying the assistant did it, covers them. The mode that drafts every write gives it to an Organization that wants it.
- **A chat card as a Draft, sent from the web app, rejected.** It would make Teams a notification channel and fail "meet users where they are". A button OfRecord drew, pressed by a connected person, under the engine's checks and the profile's sign-in rule, is the emailed page in another wrapper.
- **Let the assistant decide, not taken.** It acts in a person's turn as that person, so its decision would be recorded as the person's own without the person adopting it.
- **Let outside clients decide under a rule, rejected by the owner (2026-10-13).** OfRecord cannot observe what an outside model read, so the record could not prove the act. An attested manifest may change this by its own record.
- **Keep the line "Agents read, people write", rejected by the owner.** It leaves the product a filing cabinet for decisions made elsewhere, and the work moves to tools that keep no proof.
- **Record an Agent's act as its Sponsor's or confirmer's, rejected.** It would be a false record. The assistant is attributed to the person because the person asked in that turn; an Agent acts on its own schedule.
- **One key: the permission rule alone, not taken.** The Process author, who answers for the rules a Case runs under, must name what an Agent may do there; two keys held by different people catch drift in either.
- **A classifier as auto mode, as the Claude app's Auto is, rejected.** The Claude app's default Auto has a classifier approve connector calls, and every preset in Claude Code's repository turns bypass off. A model judging a model's act is neither deterministic nor provable. Auto here differs: each act is matched in code against a permission rule a named person wrote and a second confirmed, inside an Envelope the Process author wrote, and the record names both.
- **A separate Send for Drafts on the emailed page, or none there, rejected by the owner.** A separate control adds a second path to the same act, and none would leave the fastest place people decide outside the Draft and its measures.
- **Keep verbatim prompts in Runs, as ADR 0007 once said, rejected.** They store outsiders' text in the record; references and hashes rebuild what was read without it.

## Consequences

- The product competes on how decisions get made, with proof, not on storing them. It does not try to out-build agent runtimes or editors; it competes where an Agent or a page is bound to a Requirement.
- Organization, Project, and personal permission rules are stored and versioned as data the service reads on every assistant, MCP, and REST OAuth write, with their tests: a lower layer cannot loosen, deny wins, a rule that cannot be read fails closed, and, for the assistant and outside clients, tier 4 stays a person's act under every combination. For Agents, the tests prove the two keys and the floor.
- Agents may approve. The record must carry its proof from the first migration, the Audit package grows, and Evidence bytes in the package become a gate for any Agent judgement.
- Confirming from the emailed page or a card in one press makes stamping easier. The Draft measures show it per Process ([client architecture](../client-architecture.md), Drafts), and the blind sample keeps a person's own judgement in the count.
- An Organization where one person holds the authority to change its rules stays at Drafts. Small Organizations with one administrator, and those with few Cases of a kind, get Drafts and measures but not auto: they cannot meet the floor or the bound.
- Outside agents, a person's Claude Code and an agency's own among them, draft and do not decide. A buyer who wants one to approve is not served until an attested manifest exists.
- Injection is the sharpest risk, and the controls keep most outside material in people's hands, so auto reaches less than its name suggests until those controls can be safely loosened.
- An auditor may refuse an Agent's approval. Nothing acts on a judgement until the permission rule names the auditors who accepted it.
- Draft and confirm does not protect against these, stated plainly:
  - a Draft that carries the injection itself, a planted link, a wrong fact, or quoted private data, which a person sends because the assistant wrote it;
  - a poisoned summary steering a person's judgement, since the confirmation says what the act does, not whether the reasoning is sound;
  - an outside MCP client, its model provider, and any other server in the same conversation, all of which see whatever OfRecord's tools return;
  - approval fatigue, and Organizations that set "Always allow" in their client;
  - many small direct writes, none of which is sensitive alone;
  - a confused deputy: a requester's text asking the assistant to read what the requester cannot, which row-level security answers only because the assistant reads as the person who asked.
