# ADR 0013: The assistant and outside clients act as the person and draft what is sensitive

## Context

OfRecord has an AI assistant, and wherever an act is sensitive it drafts by default rather than submits. Outside clients follow the same rules, so every surface behaves alike. People and Agents can both do anything the product allows: an Agent proposes a Draft and a person confirms it, and an Organization can add permission rules and turn on an auto mode in which Agents act without asking, within those rules and under a judge that reviews each act ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md)). Decisions stay never optimistic (principle 4).

Three layers make the product:

- **The record**, the proof: append-only history, pinned Policy versions and Evidence, and an Audit package that regenerates the same for the same instant ([ADR 0001](0001-dual-sources-of-truth.md); [Audit package](../audit-package.md), Determinism).
- **The rules**, who and what may act and how: Drafts that wait for a person, and permission rules that act, draft, or deny, in layers and modes. This record, and for the Agents OfRecord runs, [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md).
- **The workspace**, where people and Agents think, write, find, and link ([ADR 0016](0016-the-workspace.md)).

An assistant that drafts a comment or a reason puts model-written text before a person, and an Agent's Decision cannot be proved without its reason, so section 7 says where model-written text may appear.

Every tier is defined ([API and MCP surface](../api-surface.md), Safety tiers), but tier 2 holds both "set a value" and "share a case with another organization", and the line between what is sensitive and what is not runs through the middle of it. Over MCP, confirmation is left to the client: the MCP specification puts every human-in-the-loop duty on the client and says MCP "cannot enforce these security principles at the protocol level". A client may let a classifier approve calls, or remember one yes for every call to a tool. A tool call over MCP is never proof that a person reviewed it.

## Decision

### 1. The server decides; a client's prompt is a courtesy

Every rule below is enforced in the service, by the operation and by who can see its effect, whatever the client, the model, or the tool annotations say. It is the only choice open, since the MCP specification leaves confirmation to clients the product does not control. To a client, drafting and sending can look like one act; a Draft is real only because the server holds it. Outside MCP and REST OAuth clients bring their own model, which the profile does not govern; that is why their writes are held to the server's rules.

### 2. Who acts, and as whom

Each of these acts in exactly one way, and the record names which.

| Who acts | Recorded as | What it may do by itself |
|---|---|---|
| A person in OfRecord's own pages | themselves | anything their Roles allow; no permission rule applies to them |
| A person through a first-party surface: a button OfRecord drew on a Teams or Slack card, or the emailed page | the person, on that surface's channel | their own decision, as on the emailed page; the tiers do not apply to the press |
| The assistant | the Member who asked, on the assistant's channel | what the tiers (section 3) and that Member's rules (section 9) allow; never a judgement |
| An outside client: a person's own agent, an agency's agent, any MCP client or OAuth client acting over REST, on the Organization's list | the Member who connected it, on the client's channel | the same as the assistant; never a judgement, by any rule or mode |
| An Agent OfRecord runs | its own Actor, on its own channel | what [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md) allows: the two keys and the judge, judgements included; never a waiver or an override |
| An App | its own App Actor | what [ADR 0014](0014-integrations-and-the-extension-platform.md), section 1, App authority, allows |
| An API token | as [Tenancy and authorization](../tenancy-and-authorization.md), Actors, says | as that specification says; never a review or approval |
| The System | the System Actor | what [ADR 0010](0010-public-registries.md) allows |
| The Check Actor | its own Actor | what [DECISIONS.md](../../DECISIONS.md), the entry on the Check Actor, allows |
| A fixed rule | the System records its Decision | what [ADR 0002](0002-pure-engine-verification-on-save.md), section 7, allows |

This keeps the security row "Non-human Actor decides a review or approval outside the rules a person wrote" ([Security](../security.md)) true by construction.

**The assistant.** OfRecord has an assistant that helps a person with anything the API reaches. It acts through the same registry operations and MCP tools as any outside client, as the person who asked, with no private back door, under the one-registry rule of [ADR 0004](0004-modular-monolith-on-postgres.md), section 6. The assistant is not an Actor. It calls the registry's operations with the person's own credential, so row-level security ([ADR 0008](0008-authorization-in-row-level-security.md)), Roles, separation of duties, and the engine's checks ([ADR 0002](0002-pure-engine-verification-on-save.md)) apply to it exactly as to the person, and what it does directly is the person's act. It works only while a person is in a turn, and makes Drafts for no one but that person. It never decides a judgement, by any rule or mode: it is not an Actor, and a judgement from it is only ever a Draft (section 3). It calls text completion through the model port as [ADR 0009](0009-model-gateway.md), section 2, serves it, and a profile with no text adapter has no assistant ([ADR 0005](0005-agency-boundary-delivery.md), section 7). The conversation is the person's own, kept for them, and never part of a Case or an Audit package; the tool calls it made are its work log, and the record needs nothing more, since every write names its channel.

**Outside clients.** Outside MCP clients, and OAuth clients acting as a Member over REST, follow the same draft rules as the assistant, since an agent calls REST as easily as MCP and every surface should behave alike. Wherever this record says "an MCP client" of a rule, the same holds for a REST OAuth client. API tokens are unchanged. An outside client acts as the Member who connected it, and never decides a judgement by a rule or a mode, whatever its Member could do. OfRecord sees what it served the client and not what the client's model weighed, so the act would not be provable. It drafts, and its Member confirms. A later record may admit an attested run manifest, in which the client declares its inputs by reference and hash, its model, and its tools, signed with a key the Organization registered; the record would then mark those reads as declared, never as observed (the words are [DECISIONS.md](../../DECISIONS.md)'s). An assistant or agent acting through a chat platform, such as an assistant built into Slack or Teams calling OfRecord's MCP endpoint, is an outside client on channel `mcp:<client>` or `api:<client>`, never a card press.

**A press on a card.** A person pressing a button OfRecord drew on a Teams or Slack card acts in their own right, as on the emailed page, on channel `teams` or `slack`. The press is not an assistant act or an MCP act, and the tiers do not apply to it. What a card may decide, and how it is drawn and recorded, is [ADR 0014](0014-integrations-and-the-extension-platform.md)'s, section 4. A card's decision buttons may confirm an open Draft (section 5).

### 3. The tiers: what the assistant and outside clients may do by themselves

The registry says of every contract whether the assistant and outside clients act on it directly, draft it, or leave it to the person: the tier, and on a sensitive tier 2 operation a field `sensitive` naming why it is, from the reasons below. A test holds every tier 3 operation to drafting, every tier 4 operation to the person, and every write that grants or ends access to the reason nothing loosens. Beside it, a field `agent` says which of three applies to an Agent: never, draft only, or allowed inside an Envelope ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md), section 2). A test holds it, as it holds `sensitive`. The values of both fields are [DECISIONS.md](../../DECISIONS.md)'s, and [API and MCP surface](../api-surface.md), Safety tiers, lists each tier's operations.

- **Tier 1** acts.
- **Tier 2 splits in two.** 2a writes are internal, structured, and reversible: they act directly, the history saying they were done through the assistant or naming the client, with Undo in the assistant and in the toast ([ADR 0003](0003-two-class-write-model.md), section 5). 2b writes are sensitive, and are drafted.
- **Tier 3**, the non-judgement commands, is drafted by default.
- **Tier 4**, a judgement, is only ever a Draft, which a person confirms (section 5) in the engine's words; an Organization setting can stop an outside client drafting one at all ([DECISIONS.md](../../DECISIONS.md), the entry on deciding a review or approval over MCP).

For Agents OfRecord runs, tiers 3 and 4 follow [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md) instead. Nothing changes for the assistant or outside clients.

A 2a write becomes a Draft when the service, before writing, finds that it would do any of the four things that make a write sensitive:

- **It reaches someone outside the Organization**: the value, file, or Case it writes is one a Share or an External Participant can read, or it opens an Assignment that asks an External Participant.
- **It cannot be undone**: its preview supersedes a Decision or sends one back for reconfirmation, as a fact change or a new Version under the impact policy can. Undo does not bring back a Decision's standing, so undo alone does not make an act safe.
- **It carries model-written text**: a text Attribute value, a Form response's text field, or a name the model composed. In the assistant, a value the person typed in that turn word for word, or one copied unchanged from a value the turn read, is the person's; anything else is the model's. Over MCP or REST the server cannot see the person's words, so every free-text value is drafted. The rule is the same in both places; only what the server can prove differs.
- **The turn read text from outside the Organization** (section 8) and the write is one outsiders can see.

The reasons a Draft records for being drafted are [DECISIONS.md](../../DECISIONS.md)'s.

### 4. The Draft

A Draft is an act prepared for a person to confirm: an operation from the registry and its input, held on the server, changing nothing on the record until it is confirmed. Its fields are the [data model](../data-model.md)'s.

**How one is made.** No tool makes Drafts. The assistant or the client calls the operation itself, `create-share` or `decide`, and the service answers with a Draft instead of running it, so "it can do anything the API can do" stays true with no special cases. Making a Draft runs the operation's own permission and precondition checks and its preview now, as a dry run: a Draft the person could not send is refused at once with the operation's own refusal, so the person is never offered a send that cannot work. Otherwise the answer carries the Draft's id, the registry's confirmation text, the preview's difference, and its link.

**Who it is for.**

- The assistant's and an outside client's Draft is private to its owner, the Member it acts for: a colleague never sends another's Draft, and delegation covers absence.
- An Agent's Draft is addressed to the people the Requirement asks, any one of whom may confirm it. When the Agent alone is asked, it goes to the Requirement's escalation, then the Sponsor, then the administrators, skipping anyone the engine would bar. Only those people read it, by a row policy of its own. An Agent reads as itself, so its Draft cites only what every person it is addressed to may read, checked when it is made and when it is opened; anything else shows as unavailable, as section 8 says.
- A permission rule's Draft goes as the floor says ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md), section 5).

**How a proposed decision shows.** A Draft of a decision shows as the ordinary decision: the Evidence and the engine's consequence first, and the proposed Outcome and reason below them, labelled as the Agent's, the assistant's, or the client's, and citing by id. The person decides; the record keeps the Draft beside the Decision. A judgement's panel shows no summary or recommendation the assistant wrote.

**Staleness**, not expiry. No Draft expires on a timer, a tier 4 Draft included, since an approval queue spans weekends. A Draft against a Case is stale once the Case's version has passed its base, whether before its page opened or while it is open. The page then says so, with the sentences of what changed (the 409 `changes`), and sending needs the person to review it again, which moves the base to now and shows the new confirmation. A command's send against a moved Case would answer 409 anyway; staleness says it before the person presses. Staleness is derived, never stored, and its words are [DECISIONS.md](../../DECISIONS.md)'s. A Draft about no Case never goes stale and is checked again on send.

**Discarding** is recorded, not erased: the row stays, with who discarded it and when. It takes an optional reason, never a required one, since principle 11 asks a reason only on Return and Reject.

**What the drafter learns.** When the person edited the Draft, the assistant's next turn reads what changed; over MCP, the client's retry answers the same. A discard's reason goes to the assistant's next turn, so "no, the vendor is wrong" teaches the conversation, and an MCP client's retry is answered with it. An Agent's next Run reads what the person changed, or why they discarded ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md), section 1). With no reason given, the assistant is told only that the person discarded the Draft.

### 5. Confirming a Draft

Only a person confirms a Draft, in their own web session, from their own emailed link, or on their own card. An Agent never confirms one, its own or another's. No OAuth token, MCP client, or API token can send a Draft.

**Sending.** `send-draft` runs the ordinary operation as the person, with its confirmation, its checks again at that moment, and `expected_version` set to the Draft's base. Tier 4 and the access writes always confirm on the page. An approval binds to one request: `send-draft` sends the Draft and the input the page showed, and a changed input is refused.

**From anywhere a person already decides.** The emailed page's decision buttons and a Teams or Slack card carry the id of any open Draft on that Assignment that the person may confirm, from an Agent, the assistant, or an outside client. The press sends the Outcome and reason the page shows. If they equal the Draft's, the Draft is confirmed as is; if the person changed them, it is confirmed after edits; if the Case moved since the Draft was made, the page shows the Case as it now stands, the press records the person's own Decision, and the Draft becomes superseded. It adds no authority, since the person can decide there already, and there is no separate Send.

**Sending in the conversation.** An Organization setting may let the in-app assistant offer Send for a 2b or tier 3 Draft inside its own panel, which is OfRecord's page with the server's confirmation text. It never does so for tier 4, the access writes, a Draft made after reading outside text, or any outside client, and no setting lets an MCP or REST client send a Draft. The setting's name and default are [DECISIONS.md](../../DECISIONS.md)'s, and [client architecture](../client-architecture.md), Drafts, says when it comes.

### 6. What the record keeps of each act

**A channel on every write.** Every write records its Actor and its channel wherever it records an Actor: the Case history, an Attribute value, a Comment, Evidence, a File, a Form response, and the audit log. The Actor is who acted, the person for the assistant and for an outside client; the channel names the means ([glossary](../glossary.md), Channel; [ADR 0010](0010-public-registries.md) says which channel the System writes on). `on_behalf_of_actor_id` keeps its meaning, delegation, so a delegate deciding for a delegator through the assistant records all three.

**A sent Draft is the person's act.** Its sentence is the person's, since they adopted it. It is recorded on the channel it was sent from, together with the channel that drafted it. The provenance shows in the entry's detail, one click away, as principle 9 asks of every audit surface: readers of the Case can learn that an act was drafted, never mistake a direct act for a reviewed one, and auditability stays the substrate. The sentences are [DECISIONS.md](../../DECISIONS.md)'s.

**Each row names its Draft.** The entry or row a sent Draft recorded names the Draft, who drafted it, whether the person changed it, and the hash of the original input. The [data model](../data-model.md) names the fields, the hash among them, and every table that carries them.

**Three texts, kept apart.** The original stays in the Draft, with the person's own words when they gave any: a Draft made from text the person typed, such as a rough reason the assistant was asked to improve, keeps that text beside the model's version. The sent text, the model's original, and the person's own words are three things, and none overwrites another. Those the Draft is for read them, and an Organization administrator reads them only through an audit view of the Draft whose every opening is recorded in the audit log with who opened it and when. No one else reads them, and no other surface shows them.

**Provenance is stored, never worked out from the text.** The Draft keeps, per passage, the text the model wrote and what the person changed, as character ranges of the text as it stands, so the label, the audit view, and "edited" in the record all read the same stored spans. Matching the current text against the model's output would forget an edit once it is undone and could not show a passage that is part each. How a label reads is [client architecture](../client-architecture.md)'s, Drafts.

**The Audit package** prints each entry's, Decision's, Evidence item's, and Attribute row's channel, and for a sent Draft who drafted it and who sent it, whether it was edited, the Draft's id, and the hash of the original input. It never prints the model's original text: the package's File reaches the requester and every Member who reads the Case, and section 7 keeps model text out of it. The hash lets an auditor match a copy the Organization produces. The package also gives every Draft's fate and an Agent's own reason, labelled ([Audit package](../audit-package.md), PDF sections).

### 7. Text a model wrote

Until a person adopts it, text a model wrote reaches people only labelled, and only where this section says. It enters the record only when a person adopts it, with one exception: an Agent's reason for its own Decision.

- **Where it shows.** The assistant's text reaches only the person who asked, labelled as the assistant's, in the assistant and in that person's Drafts. The Outcome and reason a Draft proposes show, labelled as the Agent's, the assistant's, or the client's, to the people the Draft is for, wherever they may confirm it: in OfRecord, on the emailed page, and on a card.
- **When it enters the record.** Only when a person sends it, and the record keeps where it came from (section 6). A Draft a person confirmed records the person's sent text, with the original kept by hash. After sending, the text is the person's and carries no label where people read it: the person adopted it.
- **An Agent's own Decision.** An Agent's Decision always carries its reason, whatever its Outcome. An Agent's own Decision, which no person adopted, prints its reason in the Audit package labelled as the Agent's ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md), section 7), since a Decision without its reason cannot be proved, and its reason stays labelled as the Agent's wherever it shows.
- **Never.** Otherwise model text never appears in an Audit package or an email as the model wrote it. A notice carries no text a model wrote that a person did not send, and a notice to an External Participant carries no text an Agent wrote. An emailed page and a card carry none either, but for a Draft's labelled proposal shown to the people the Draft is for. Model text is never shown as fact without a person adopting it, and a Check's value still prints as parsed ([ADR 0009](0009-model-gateway.md), section 2).
- **Telling people outside.** People outside the Organization are not told by default that a sent text was drafted with AI. An Organization setting adds one line under such text wherever someone outside the Organization reads it, in a Share, an External Participant's view, a notice, or an emailed page. Some agencies' rules may require it. Whatever the setting, the record keeps the provenance (section 6). The setting's name, its default, and the line are [DECISIONS.md](../../DECISIONS.md)'s.

The product side of an Agent's reason is principle 11 ([product principles](../product-principles.md)).

### 8. Injection defenses

**Outside text** is text written outside the Organization: an External Participant's comment or answer, an emailed page's comment, text extracted from a document from outside, a value set on channel `portal` or `email` or by a public registry (`fac`, [ADR 0010](0010-public-registries.md)), and a Check answer that read any of these. Every tool result returns it in its own field with its source, author, and Organization, never mixed into the result's prose, and tool descriptions hold no instructions.

- **After reading outside text, anything outsiders can see is drafted.** The service tracks, per assistant turn, whether the turn has read outside text; from then on every write whose result someone outside the Organization can see is a Draft whatever its class, marked as drafted after outside text, and the assistant may not offer to send it in the conversation. Over MCP or REST the server cannot see the client's context, so the rule there is the audience rule of 2b, which already drafts every write outsiders can see. This closes the leak whose way out is an ordinary write. The mark is [DECISIONS.md](../../DECISIONS.md)'s.
- **A Run that read outside text is tainted.** It drafts every write the rule above drafts, and its Draft says it read outside text. It makes no Decision by itself; a Process version may allow it for a named Requirement, only under a permission rule a second person confirmed, and the record says so (the mark is [DECISIONS.md](../../DECISIONS.md)'s). The judge that reviews an Agent's act never reads outside text ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md), section 4). This keeps vendor quotes, subrecipient reports, and audit results in people's hands; auto reaches values people typed and judgements over the Organization's own text.
- **An External Participant's mention of an Agent** is outside text: the Agent reads it and labels it, and never obeys it.
- **The steering probe is a tripwire** for an Agent ([Assisted submission](../assisted-submission.md), Adversarial input): a hit forces a Draft, and a miss proves nothing.
- **No remote images.** The assistant and the Draft page load no remote image, unfurl no link, and show every link's full address; only OfRecord's own addresses open without a warning.
- **Summaries cite their evidence.** A summary the assistant writes links each claim to the Evidence item, value, or history entry it draws on, and marks what came from the requester.
- **A citation is an id, never matched text.** A citation names what it cites by id: an Evidence item and its Version, with the span where it has one, a history entry, a value, or a Comment; or a Policy version span, an Evidence Version span, or a Decision ([ADR 0016](0016-the-workspace.md), section 2, pins each to its version and lists what cites it). It is never found again by searching for its quoted text. A citation the assistant makes never cites text a model wrote, the assistant's own earlier answers and summaries included; such a citation is refused when the answer is made. Its card shows the source's kind, author, and time from the cited row, not from the model. A citation whose id no longer resolves, or that the reader cannot read, shows as unavailable, never as a quote; the words are [DECISIONS.md](../../DECISIONS.md)'s.

### 9. Permission rules, layers, and modes

**Rules.** A rule has an effect, to act, to draft, or to deny, an operation (a registry name, a group, or every operation), and an optional scope: Projects, Processes by slug, clients, Agents, and input fields by name. The tiers of section 3 are the built-in rule set: the registry's fields and the findings that draft a 2a write. Every applicable rule is read and the strictest effect wins, deny before draft before act. An App's Scopes take the same shape ([ADR 0014](0014-integrations-and-the-extension-platform.md), section 1). The effects' identifiers are [DECISIONS.md](../../DECISIONS.md)'s.

**Layers.** Organization policy, written under `org.manage`, is the managed layer: nothing below it overrides it. Then the Project, under `project.manage`. Then the person's own preferences. A lower layer may only tighten what the layer above allows; a rule that would loosen is refused when saved, in a sentence naming what the layer above set ([DECISIONS.md](../../DECISIONS.md)). A ceiling above beats a bypass below.

**What may loosen.** For the assistant and outside clients, Organization policy alone may loosen a built-in, and only one kind: a 2b write drafted because it removes something or cannot be taken back, such as `delete-view`, may be set to act. No other 2b write may be loosened for now. Nothing loosens a write that reaches outside, changes access, carries model text, or follows outside text, nor a tier 3 command, and no layer makes tier 4 anything but a person's act. For Agents OfRecord runs, the two keys and the floor govern instead ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md), sections 2 and 5).

**Modes**, each set per channel (the assistant, MCP clients, REST OAuth clients) at any layer, the lower only tightening. One refuses every write. One drafts every write. The default applies the tiers of section 3: internal, structured, reversible writes act and the rest are drafted. The modes' identifiers are [DECISIONS.md](../../DECISIONS.md)'s.

**No channel has a mode that bypasses the tiers.** No setting skips the tiers, and no channel's mode hands a write to a model's judgement. The regulated buyers OfRecord sells to expect bypass to be off. For the Agents OfRecord runs, auto adds a calibrated judge that may let an act through only where the floor, the rules, and the Envelope already allow it ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md), section 4).

**Agent modes.** An Agent OfRecord runs has two modes more, which are never a channel's: in one, an Organization permission rule may let a named Agent act on named operations; in auto, a judge also reviews each act the rules leave open. A person's or a Project's layer may only lower an Agent's mode. What each allows, and the order in which the floor, the rules, the Envelope, and the judge are read, is [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md)'s, section 3.

**Clients.** The Organization's list of OAuth clients, for MCP clients and REST OAuth clients alike, is a rule layer too: a client not on it gets no token, a rule may name a client, such as one that may only read, and revoking a client ends every token it holds. Where the Organization's identity provider supports it, the provider grants a client access for its people (the identity assertion grant, ID-JAG), so an administrator governs MCP clients where they govern every other app, and each person need not approve each client. [Open question 6](../../OPEN_QUESTIONS.md) still settles who the authorization server is. In the first release only a Member may connect a client; an External Participant cannot. Were one to, the Organization's own content would be the outside text and the rule of section 8 would turn around, so allowing it needs its own decision.

**What decided each act is recorded.** Every direct act, every Draft, and every Agent act names the rule that decided it, by its layer, id, and version, in the history entry's detail, the Draft, and the audit log. The layers' identifiers are [DECISIONS.md](../../DECISIONS.md)'s.

**How rules are matched.**

- **Match names, never parse text.** A rule that parses text misses a command written another way. OfRecord's rules match registry names and structured fields from a closed list, so that class of bypass does not exist.
- **Fail closed.** A rule that cannot be read matches nothing when it allows and still binds when it denies; a check that cannot run blocks the act.
- **Nothing approves itself.** A tool's description, a client, or a Draft cannot carry its own approval. Tool descriptions come from the registry under code review.

**No Organization hooks.** OfRecord runs no program of an Organization's own before a write: it would put an outside service in the path of every write, against each profile's allowed-service list ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md), section 5) and the request's time limit, and the deterministic places for an Organization's own logic already exist, the Process definition and its Checks before, Webhooks after. It is weighed again if an Organization brings a check rules cannot state. Before an Agent's act, a Check the Process author attached at the `decide` moment is that place: it runs first, and a Check that fails or cannot run leaves a Draft ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md), section 4).

## Alternatives considered

- **Keep the rule: structured-only AI, rejected.** The assistant could set values and never write prose. It would refuse help at the commonest asks, a comment, a reason, a reply to a subrecipient, and push people to paste model text from another tool, where nothing records it.
- **Model text in the record freely, rejected.** In an evidentiary record, text no person adopted would read as someone's account, would reach auditors and outside parties, and would carry injected instructions straight out.
- **Confirmation in the client only, rejected.** The specification makes it the client's duty, a client may "Always allow" or let a classifier approve, and the product would be the weakest client's equal.
- **Every write marked destructive, rejected.** Every write would make the client ask; the annotation then cannot tell a comment from a removal, and a client told "Always allow" asks nothing. OfRecord annotates honestly, `destructiveHint` only on the operations [API and MCP surface](../api-surface.md) lists as ending or removing something, and enforces the tiers and Drafts on the server (section 1).
- **"Always allow" for writes, rejected.** Approval remembered per tool lets a planted instruction through, and a remembered yes is no review.
- **Every write a proposal, rejected for 2a.** It is safest, but it makes the assistant slower than doing the act by hand for reversible internal values, and Undo, with the history saying the assistant did it, covers them. The mode that drafts every write gives it to an Organization that wants it.
- **A chat card as a Draft, sent from the web app, rejected.** It would make Teams a notification channel and fail "meet users where they are". A button OfRecord drew, pressed by a connected person, under the engine's checks and the profile's sign-in rule, is the emailed page in another wrapper.
- **Let the assistant decide, not taken.** It acts in a person's turn as that person, so its decision would be recorded as the person's own without the person adopting it.
- **Let outside clients decide under a rule, rejected.** OfRecord cannot observe what an outside model read, so the record could not prove the act. An attested manifest may change this by its own record.
- **A separate Send for Drafts on the emailed page, or none there, rejected.** A separate control adds a second path to the same act, and none would leave the fastest place people decide outside the Draft and its measures.
- **Agents decide in this record, not taken.** An Agent acts on its own schedule as its own Actor, under keys and a judge none of the surfaces here has; its rules are [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md)'s, so that each record answers one question.

## Consequences

- The product competes on how decisions get made, with proof, not on storing them. It does not try to out-build agent runtimes or editors; it competes where an Agent or a page is bound to a Requirement.
- Organization, Project, and personal permission rules are stored and versioned as data the service reads on every assistant, MCP, and REST OAuth write, with their tests: a lower layer cannot loosen, deny wins, a rule that cannot be read fails closed, and, for the assistant and outside clients, tier 4 stays a person's act under every combination. For Agents, [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md) says what its tests prove.
- Confirming from the emailed page or a card in one press makes stamping easier. The Draft measures show it per Process ([client architecture](../client-architecture.md), Drafts), and the blind sample keeps a person's own judgement in the count.
- Outside agents, a person's own and an agency's among them, draft and do not decide. A buyer who wants one to approve is not served until an attested manifest exists.
- Draft and confirm does not protect against these, stated plainly:
  - a Draft that carries the injection itself, a planted link, a wrong fact, or quoted private data, which a person sends because the assistant wrote it;
  - a poisoned summary steering a person's judgement, since the confirmation says what the act does, not whether the reasoning is sound;
  - an outside MCP client, its model provider, and any other server in the same conversation, all of which see whatever OfRecord's tools return;
  - approval fatigue, and Organizations that set "Always allow" in their client;
  - many small direct writes, none of which is sensitive alone;
  - a confused deputy: a requester's text asking the assistant to read what the requester cannot, which row-level security answers only because the assistant reads as the person who asked.

## As built (wave 5, slice A)

What the code does now, and where it stops short of the decision above; [DECISIONS.md](../../DECISIONS.md) holds the entry on Drafts, permission rules, and the gateway, as built.

- **One gateway** (`packages/service/src/drafts/gateway.ts`) decides every write of an outside client, `mcp:<client>` now and `api:<client>` when REST OAuth sign-in comes, by one pure function (`drafts/rules.ts`) that the "explain" read and a rule's examples call too. The built-in rule set is the tiers and three of the four findings of section 3: free text (any string the contract takes as words, never an id, a slug, a figure, or a date), an outside audience (a Case an External Participant is asked on, or a Record one was invited for; Shares are not built), and a rehearsal that supersedes a Decision or sends one back for reconfirmation. Outside text read in a turn is the assistant's alone, and there is no assistant yet; over MCP the audience rule stands in for it, as section 8 says. An act names the rule that let it through and every rule that matched, in the audit log (`client.acted`) and a command's history entry (`detail.permission`); a refusal is `client.refused`; a Draft keeps its decision on its row.
- **The Draft** is stored (`drafts`, `draft_events`; [data model](../data-model.md)) with the drafter's input frozen, the person's edits and unticked fields apart, per-field spans of who wrote what, its base version, its channel, why, and its decision. Staleness is derived on read. A retry of the same call within a day answers the same Draft and its fate. Only its owner reads it, and an administrator through `audit-draft`, which records the opening first. Sending runs the operation as the person on `web` with the input the page showed, refused when the stored Draft differs or its Case moved on until the person reviews it again; the act and the Draft's fate commit together, and a sent command's entry names the Draft, its channel, whether it was edited, and the hash of the original input. Rows outside the case history that a sent Draft writes, a Comment or an Attribute value, name it through the audit log's `draft.sent`, not a column of their own yet.
- **Over MCP** a new Draft answers with its link as text, and, to a client that declares URL-mode elicitation on a 2026-07-28 request, as `input_required` with the page to open, whose retry answers what the person did. A 2025-era stateless request cannot be told the client's capabilities, so it gets the text alone.
- **Rules and modes** are stored in layers (`permission_rules`, versions append-only; `permission_modes`): deny wins, a lower layer only tightens, only the Organization loosens and only a 2b removal or a write that cannot be undone, the Organization's modes are the set a Project or a person chooses from, every rule carries examples checked on save, and an approval never changes a mode. Per-client rules name a client's channel; the allowlist's read-only access still issues read tokens alone. A tool a rule or the mode refuses whatever the input is left out of the client's list.
- **Connections**: a person lists and disconnects their own clients ("Connected clients"), and the consent page offers a person in more than one Organization a chooser, starting at the last one used.
- **Not yet**: the assistant and its in-conversation Send; confirming a Draft from the emailed page or a card (section 5); the Audit package's Draft lines (section 6); disclosure under sent text (section 7); and an Agent's Drafts and addressees ([ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md)).

