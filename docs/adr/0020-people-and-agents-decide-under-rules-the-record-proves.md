# ADR 0020: People and Agents decide under rules, and the record proves who did what

**Status:** Accepted, 2026-10-13. The owner set the direction on 2026-10-13 and accepted the recommended design as a whole. The parts the owner answered directly are marked "(owner, 2026-10-13)"; the rest are this record's choices to carry them out, open to the owner like any other; the values it leaves open are `DECISIONS.md` entries, as the ADR index requires. Supersedes [ADR 0017](0017-assistant-acts-through-mcp-drafts-what-is-sensitive.md) section 9, and, for Agents OfRecord runs, every statement in ADR 0017 that an Agent only reads or never decides: its Context ("an Agent or a token acting under its own identity never decides"), section 5 ("Unattended agents read; people write"), section 7's "no layer makes tier 4 anything but a person's act", the paragraph "No bypass", and the tier 3 limit in "Nothing loosens", and its Consequences on tier 4 and on `{ agent }`. Amends ADR 0017 sections 1 (the tier 4 row), 2 (who reads and confirms a Draft, and the emailed page), 3 and 4 (what the record, the Audit package, and the labels show of an Agent's text); and, through ADR 0017, the model-text rule of [ADR 0009](0009-model-gateway.md) and [ADR 0016](0016-inbox-personal-notification-state.md). Amends [ADR 0018](0018-integrations-and-the-extension-platform.md) section 5: a card may carry an open Draft's id and an Agent's labelled proposal. Amends the `DECISIONS.md` entry on the fixed rule, whose "A model never decides a review or approval" and "never for a model" no longer hold as written. The assistant and outside clients keep ADR 0017's rules. Nothing here is built.

## Context

Until this record, the README's test asked whether a feature helps an organization run a review-and-approval process an auditor will accept. The owner's direction of 2026-10-13 is that recording a decision is worth less than how the decision gets made, and that durable agents make this a new era. The test changes to three things together: better decisions, reached faster, that the Organization can prove (owner, 2026-10-13). An auditor's acceptance is part of what "prove" means; it is no longer the whole test.

The owner also set the shape of the work. People and Agents can both do anything the product allows. An Agent proposes a Draft and a person confirms it, as Claude Code does. An Organization can add permission rules and turn on an auto mode in which Agents act without asking, within those rules (owner, 2026-10-13). And the flows Obsidian is best at, writing, linking, finding, and structuring, are not dismissed because Obsidian is not built for agents: the question is what they become when people and Agents share them.

Three layers make the product under that test, and OfRecord has one of them:

- **The record**, the proof: append-only history, pinned Policy versions and Evidence, and an Audit package that regenerates the same for the same instant ([Audit package](../audit-package.md), Determinism). Built.
- **The rules**, who and what may act and how: Drafts that wait for a person, permission rules that act, draft, or deny, layers and modes, after Claude Code (ADR 0017 sections 2 and 7). Specified and not built.
- **The workspace**, where people and Agents think, write, find, and link. Barely present: a Comment, a Policy version pasted whole ([Client architecture](../client-architecture.md), Policies), and files edited in other tools ([Documents](../documents.md), the opening paragraph).

Each layer alone fails. Obsidian has no identity, permissions, or record, and its links resolve to the current file and cannot pin a version (`~/dev/research/obsidian/areas/08-documents-editor.md`, "Limit"). Claude Code leaves no record an auditor accepts. A record with nothing upstream is a filing cabinet that any agent platform can imitate with a log. Together they are defensible, because proof is what lets an Organization hand work to an Agent.

Until this record the documents forbade what the owner asks, and the code still does. The glossary's Agent "Reads only". An assignment policy may name an Agent on submission and acknowledgement Requirements only ([Process definition](../process-definition.md), the `{ agent }` assignment). ADR 0017 makes tier 4 "Only ever a Draft" and has "No bypass" (section 7), and its section 9 says a model never decides a review or approval. The security table's control for Agent prompt injection was "Agents propose only". In the code, the engine's `decideRefusal` refuses any non-person on a review or approval (`packages/engine/src/evaluate/actions.ts`), and the registry's `execute` refuses a non-person on any `personOnly` operation (`packages/service/src/registry/execute.ts`). The schema already admits an Actor of kind `agent` (`packages/db/src/schema/tenancy.ts`).

Evidence, kept outside the repository with the atlas: the Obsidian teardown (`~/dev/research/obsidian/`, desktop 1.14.4, mapped 2026-10-11), its takeaways for OfRecord re-judged against HEAD on 2026-10-12, and the strategy reading of 2026-10-13 (`ofrecord-decision-workspace.md`) that maps Obsidian's flows, Claude Code's permission model, and these documents against the new test. ADR 0017's own evidence on Claude Code, the Claude app, Attio, Linear, Stripe, and the injection record stands.

## Decision

### 1. The test, and how it is measured

The README's test is the one of Context; its words are a `DECISIONS.md` value. Each part is measured from the history, with baselines taken from existing Cases before any Agent works on them:

- **Faster:** the time from a Requirement opening to its satisfaction, which `get-process-health` already reads without a model ([Assisted submission](../assisted-submission.md), Process health).
- **Better:** fewer Decisions later returned, reopened, reversed, or found wrong when a person reviews a sample. How often a blind person's Outcome differs from an Agent's measures the Agent, not the Decision.
- **Provable:** the share of Decisions an auditor can rebuild from the Audit package alone: who or what decided, under which rule, with what in front of them.

### 2. Who may act

| Who | Acts as | May draft | May act by itself |
|---|---|---|---|
| A person | themselves | not applicable | anything their Roles allow, as today |
| The Assistant (ADR 0017) | the Member who asked | as ADR 0017 says | as ADR 0017's tiers and that Member's rules allow; never a judgement |
| An outside client: a person's Claude Code, an agency's own agent, any MCP or REST OAuth client | the Member who connected it | as ADR 0017 says | as ADR 0017's tiers and that Member's rules allow; never a judgement (owner, 2026-10-13) |
| An Agent run by OfRecord | its own Actor | anything its tools reach, but waiving and overriding | what section 5's two keys allow, judgements included |

An outside client never decides a judgement by a rule or a mode, whatever its Member could do. OfRecord sees what it served the client and not what the client's model weighed, so the act would not be provable. It drafts, and its Member confirms. A later record may admit an attested run manifest, in which the client declares its inputs by reference and hash, its model, and its tools, signed with a key the Organization registered, and the record says "declared", never "observed". API tokens and Apps never decide a review or approval, as before.

### 3. The Agent

- **Identity.** An Actor of kind `agent`, with its own grants, as the Check Actor has, writing on its own channel. The record never shows an Agent's act as a person's.
- **Version.** A version fixes the Agent's goal, instructions, tools, pinned model, and the code that assembles its inputs from references. Any change saves a new version, which starts able to draft only, and its track record starts again.
- **Sponsor.** An active Member answers for the Agent. Its permissions are its tools intersected with its Sponsor's live grants, as an API token's are. If the Sponsor loses that authority, the Agent is suspended and an Assignment goes to the administrators.
- **Budget.** Limits per Run and per day on model use, time, acts, amounts, and open Drafts. At a limit the Run pauses and the Sponsor is asked.
- **Assignment.** An assignment policy may name an Agent on any Requirement kind. The Case says whom it waits on, an Agent by its name.
- **Runs.** A Run wakes on an event, a deadline, a resolved Draft, or a Member's mention, and resumes from the Case as it stands and the fate of its earlier Drafts. Nothing depends on a model's context surviving between Runs.
- **Notes and steering.** An Agent's working notes are a Document per Case, not Evidence until a person adds them. A Member steers by mentioning it, by editing or discarding its Draft with a reason, by pausing it, or by lowering its mode. An External Participant's mention is outside text, read and labelled, never obeyed. An administrator can pause every Agent at once.

### 4. Drafts and confirming them

ADR 0017's Draft stands, with these changes:

- **An Agent's Draft is addressed to the people the Requirement asks**, any one of whom may confirm it, not to one owner. When the Agent alone is asked, the Draft goes to the Requirement's escalation, then the Sponsor, then the administrators, skipping anyone the engine would bar. Only those people read it, by a row policy of its own. It cites only what every one of them may read. The Assistant's and outside clients' Drafts stay private to their Member.
- **A Permission rule Draft is addressed to the other people who may change the Organization's rules.** One of them confirms it; its saver cannot (section 6).
- **Shown as the ordinary decision**, the Evidence and the engine's consequence first, the proposed Outcome and reason below them, labelled as the Agent's or the client's and citing by id. The person decides; the record keeps the Draft beside the Decision.
- **Confirmed from anywhere a person already decides** (owner, 2026-10-13). The emailed page's decision buttons and a Teams or Slack card carry the id of any open Draft on that Assignment that the person may confirm, from an Agent, the Assistant, or an outside client. The press sends the Outcome and reason the page shows. If they equal the Draft's, the Draft is confirmed as is; if the person changed them, it is confirmed after edits; if the Case moved since the Draft was made, the page shows the Case as it now stands, the press records the person's own Decision, and the Draft becomes superseded. It adds no authority, since the person can decide there already, and there is still no separate Send. ADR 0017 kept tier 4 Drafts off the emailed page, and ADR 0018 kept Drafts off cards; both change for this.
- **Only a person confirms a Draft**, in their own web session, from their own emailed link, or on their own card. An Agent never confirms one, its own or another's.
- **Measured.** How each Draft fared, sent as is, edited, or discarded, the time from drafting to confirming, and which Evidence the person opened, so a Process shows whether its Drafts are read or stamped.

### 5. Two keys: the Envelope and the permission rule

An Agent acts without a person's confirmation only when two independent keys both say it may. Either can refuse, and a refusal leaves a Draft.

- **The Envelope** is part of the Process version, written by its author and verified on save. It names the operations and Outcomes an Agent may perform on named Requirements, each with `when` tests and rule tables, the same pure tests as `appliesWhen`, so the engine evaluates it without a model. The verification report names every Requirement an Agent may decide. A Process with no Envelope lets no Agent act by itself: this is the per-Process opt-in.
- **The permission rule** is ADR 0017's, in its layers: the Organization, then the Project, then the person, each lower layer only tightening. Two modes join ADR 0017's three: one in which an Organization permission rule may let a named Agent act on named operations, and an auto mode in which, inside the Envelope, the default is to act. Auto is permission rules evaluated in code against registry names and structured fields. It is never a classifier. Deny still beats draft, and draft beats act.
- **What an Agent drafts but never does by itself.** Operations that change who is asked or the rules themselves: removing a Requirement, reassigning, taking from a pool, delegating, saving a definition or a Policy, and every setting, grant, permission rule, and mode. No Envelope can name them. **What an Agent never does at all:** waiving a Requirement and overriding a veto (owner, 2026-10-13). The registry gains a field per operation saying which of the three applies, held by a test as ADR 0017's `assistant` field is.
- **A rule from a Draft.** An administrator may make a permission rule from a Draft, after seeing how many past Cases it would have reached. A person's repeated confirmations never become a rule by themselves.

### 6. The floor

No layer, rule, or mode loosens these, except where a line says how. Each is a check in the service.

- Every permission rule, mode change, and Agent names an accountable Member. If that Member loses the authority, it is suspended until a current holder reaffirms it.
- Letting an Agent act on a judgement takes a second person: one who may change the Organization's rules saves the permission rule, and a different one confirms it (owner, 2026-10-13). An Organization where one person holds that authority stays at Drafts.
- Separation of duties binds the Agent, its Sponsor, and the rule's setter as deciders. An Agent never decides a Case any of them started or where `distinctFrom` bars them. Agents that share a Sponsor or a pinned model count as one decider toward a count of distinct deciders, so two such Agents never satisfy a Requirement that asks for two, since their errors are not independent.
- An Agent never confirms a Draft, and never changes permission rules, modes, budgets, grants, or settings by itself; it may draft such a change for a person.
- An Agent's act rests only on values a person supplied or confirmed. A value an Agent itself wrote, if read for a Decision, makes the Decision a Draft.
- A Run that read outside text makes no Decision by itself (section 8); a Process version may allow it for a named Requirement, only under a permission rule a second person confirmed, and the record says so (owner, 2026-10-13).
- Some Outcomes stay Drafts under every layer in the first release, and waiving and overriding are never an Agent's (owner, 2026-10-13); `DECISIONS.md` names the Outcomes.
- No proof, no act: the act and its record commit together under the Case lock, or neither does.
- The deployment profile sets a ceiling for Agents, as it caps Checks, and boundary shapes start it at its lowest.

### 7. What the record keeps, and an Agent's text

One append-only row per Agent act, written in the act's transaction. The history entry, Decision, Evidence, Attribute value, or Comment points to it, as ADR 0017 has each point to a sent Draft. It keeps:

- who: the Agent, its version, and its Run, the Sponsor, the channel, and the person who confirmed, if one did;
- how: confirmed as is, confirmed after edits, or acted under a rule; the Draft and its route; the times;
- the two keys: the Envelope's Process version, id, text then, and author; the permission rule's layer, id, version, text then, setter, accountable Member, and second confirmer; each test with the value it read; the mode and ceiling in force;
- what it read: every source by id, Version, and hash, whether it was outside text, whether an Agent last wrote it, and the Case version read;
- what it produced: the operation, the input's hash, the history entry, and the reason with its authorship;
- the guards: the budget left and whether the act was in a blind sample.

It keeps references and hashes, not verbatim prompts: verbatim prompts would store outsiders' text, and the references let an auditor rebuild what was read.

**An Agent's text.** An Agent's Decision always carries its reason. Its proposal and reason show, labelled as the Agent's, to the people a Draft is addressed to, in OfRecord, on the emailed page, and on a card. A Draft a person confirmed records the person's sent text, with the Agent's original kept by hash, as ADR 0017 holds. An Agent's own Decision, which no person adopted, prints its reason in the Audit package labelled as the Agent's, since a Decision without its reason cannot be proved. Notices to External Participants carry no text an Agent wrote. This amends ADR 0017's rule that model-written text never appears in an Audit package or an email as the model wrote it, for an Agent's own Decisions and for Drafts shown to the people who may confirm them.

The engine renders every Agent act as a sentence that names the Agent and its version, the Outcome, the mode, the Envelope and its author, and the permission rule and its setter. The Audit package adds the decider, Envelope, rule, and mode to each Decision, the Agents to its Actors, a section of Agent acts beside the automated checks, the permission rules in force at the package's instant, and every Draft's fate: sent as is, edited, discarded with its reason, stale, or superseded. A proposal a person overrode is part of how the decision was made. The package stays deterministic. Evidence bytes in the package come before any Agent decides a judgement, since an auditor must be able to see what the Agent read.

An Agent's act reopens as a fixed rule's does: a change to a fact or Evidence Version it read supersedes it and reopens the Requirement for people, whatever the impact policy, since it holds no person's judgement to keep.

### 8. The path to an Agent's approval, and injection

An Agent decides a review or approval by itself only after every one of these, in order:

1. The deployment profile's ceiling for Agents allows acting. The operator sets it; boundary shapes start at its lowest.
2. The Process author saves a version whose Envelope names the Requirement and the Outcomes. Its verification report says so.
3. The Agent proves itself there. It drafts, and its proposed Outcome is scored against the Outcome a person records blind at the same Case version, with a wrong approval and a wrong return counted apart, since a wrong approval may move money or access. Its proposal is withheld from the people deciding in a blind sample while it proves itself, as a `decide` Check is sampled ([Assisted submission](../assisted-submission.md), Proving). The bound and the sample rate are `DECISIONS.md` values.
4. The permission rule is tried: as a dry run, then against closed Cases read as of their decision times, saying how many it would have decided and where people decided otherwise.
5. One administrator saves the permission rule, naming the customer's auditors who accepted Agent decisions on that Process and when (owner, 2026-10-13); a second administrator confirms it. The record keeps both and the auditors' names.

An Agent whose agreement falls is dropped back to drafting and its Sponsor is asked.

**Injection.**

- **Outside text makes a Draft.** Text from outside the Organization taints the Run that read it: an External Participant's answer, text extracted from a Document from outside, a value a public registry set, and a Check answer that read any of these. A tainted Run makes no Decision by itself, and drafts every write ADR 0017 drafts after outside text; the Draft says it read outside text. Only the route in section 6 loosens this. It keeps vendor quotes, subrecipient reports, and audit results in people's hands; auto reaches values people typed and judgements over the Organization's own text.
- **The steering probe is a tripwire.** A hit forces a Draft; a miss proves nothing.
- **Reads are limited to the addressees.** An Agent reads as itself, so a Draft cites only what every person it is addressed to may read, checked when it is made and when it is opened; anything else shows as ADR 0017 section 5 words it. Citations are by id, never matched text, and a quoted passage must equal the cited span, checked by code.

### 9. Boundary profiles

A boundary install calls nothing outside its boundary and may have no model. It keeps everything that needs no model: permission rules and Drafts, the floor, the record, typed references, filters, working text, and the fixed rule. Its own agent may connect inward as an outside client once the Organization allows it, and drafts. A hosted Agent needs a text endpoint the profile authorizes. "Faster" is weaker there; "provable" is whole.

### 10. The workspace

The workspace takes Obsidian's flows into the Case, bound to its Requirements, and nothing outside a Case, Record, or Policy:

- **References both ways, and Cited by.** A reason, Comment, or page cites a Policy version span, an Evidence Version span, or a Decision by id and version, and the cited item lists everything that cites it ("Cited by"), counted over what the reader may read. Links stay pinned to the version cited, which Obsidian cannot do.
- **Questions that replay.** Filters by Attribute value, and every question asked toward a Decision stored with its filter, instant, and the rows it returned, so it can be asked again as of then.
- **Working text.** Memoranda, determinations, analyses, and minutes are authored pages kept as Documents, not as Forms with rich-text fields (owner, 2026-10-13). A page is written on the server, revision by revision, each revision kept with its author spans, person or Agent. Freezing it makes a Version only when every reference resolves and every quotation equals what it cites; the Version, whose source is OfRecord itself, is then Evidence like any other. One writer at a time comes first, with suggestions arriving as Drafts, from outside clients at once and from Agents once they run; several writers at once later. It is soft data until frozen, so it needs no Case lock, and it never becomes a Decision by itself.
- **Files for outside agents, later.** A Case's material may be exposed to an outside agent as resources and, later, as a folder it pulls; every change it makes comes back as Drafts. Files never become the record's source of truth, nothing merges silently, and an embed never shows a later version than the one cited.

### 11. Phasing

The gateway first, hosted Agents second (owner, 2026-10-13).

1. **The gateway, with the first MCP release (Phase 2):** ADR 0017's core, so any outside agent drafts under permission rules and the record shows it: Drafts and their page, the permission rule layers and ADR 0017's three modes, the client list, the channel on every write, provenance, and section 4's confirming from the emailed page and cards.
2. **The workspace's first slice, right after it in Phase 2** (owner, 2026-10-13): typed references and Cited by, filters and replayable questions, and working text with one writer. It needs no model of OfRecord's.
3. **The fixed rule,** by its own record, as its `DECISIONS.md` entry requires: a Decision made with no model, in every profile, boundary installs included.
4. **Hosted Agents, once text completion lands (Phase 3):** the Agent Actor with its Sponsor and version, routed Drafts and their row policy, the registry field of section 5, the two new modes, and the Agent act row, all from their first migrations, since an insert-only table cannot gain values for rows already written; then Agents acting on submissions and acknowledgements, then one review Requirement after it has proved itself. Importing historic trackers as closed Cases leads Phase 3, since it gives the baselines of section 1.

### 12. Where the documents change

Now, with this record: README.md (the opening, the test, what it is not, how it works, the closing line); [Product principles](../product-principles.md) (the opening line, principles 4 and 11, and principle 12); the [glossary](../glossary.md)'s Agent, Assignment policy, Draft, Review gate, Run, and Channel, the new Sponsor, Envelope, Permission rule, and Mode, and the note on "decision table"; the [roadmap](../roadmap.md)'s MCP line, two new Phase 2 lines, the Agents, Authoring, and Documents lines, and the build order; [Documents](../documents.md) (Version sources and structured work products); the [security](../security.md) row on Agent prompt injection; [API and MCP surface](../api-surface.md), a pointer at the tier 4 and modes lines; the status lines of ADRs 0009, 0016, 0017, and 0018 and the [ADR index](README.md); and `DECISIONS.md`.

In the package that builds each, written first as the other plans do: ADR 0017's sections 1 to 4 in full; [Process definition](../process-definition.md)'s `{ agent }` assignment, its `non-human-judgement` finding, and its count of distinct deciders; [Tenancy and authorization](../tenancy-and-authorization.md) for Agent grants and the Draft row policy; [API and MCP surface](../api-surface.md) for the safety tiers, the new operations, `run-agent`, and the registry field; [Case model](../case-model.md) for an Agent's authority; [Audit package](../audit-package.md) for its new sections; [Data model](../data-model.md) for the new tables and the Draft's readers; [Deployment profiles](../deployment-profiles.md) for the Agent ceiling; [Client architecture](../client-architecture.md) for the decision panel and working text; and the code named in Context.

## Alternatives considered

- **Keep ADR 0017's line: Agents read, people write.** Rejected by the owner. It leaves the product a filing cabinet for decisions made elsewhere, and the work moves to tools that keep no proof.
- **Let outside clients decide under a rule.** Rejected by the owner (2026-10-13). OfRecord cannot observe what an outside model read, so the record could not prove the act. An attested manifest may change this by its own record.
- **Hosted Agents before the gateway.** Rejected by the owner. The gateway serves the agents customers already have, works in every profile, and builds the Drafts and rules hosted Agents need anyway.
- **Keep the workspace in Phase 3.** Rejected by the owner. Writing is where decisions get made, and references are what make writing provable, so they ship together and early.
- **A separate Send for Drafts on the emailed page, or none there.** Rejected by the owner: a separate control adds a second path to the same act, and none would leave the fastest place people decide outside the Draft and its measures.
- **Let the Assistant decide.** Not taken: it acts in a person's turn as that person, so its decision would be recorded as the person's own without the person adopting it.
- **A classifier as auto mode,** as the Claude app's Auto is. Rejected. ADR 0017 records that the Claude app's default Auto has a classifier approve connector calls, and that every preset in Claude Code's repository turns bypass off. A model judging a model's act is neither deterministic nor provable. Auto here differs: each act is matched in code against a permission rule a named person wrote and a second confirmed, inside an Envelope the Process author wrote, and the record names both.
- **One key: the permission rule alone.** Not taken. The Process author, who answers for the rules a Case runs under, must name what an Agent may do there; two keys held by different people catch drift in either.
- **Record an Agent's act as its Sponsor's or confirmer's.** Rejected: a false record. ADR 0017 attributes the Assistant to the person because the person asked in that turn; an Agent acts on its own schedule.
- **Keep verbatim prompts in Runs.** Rejected: they store outsiders' text in the record; references and hashes rebuild what was read without it.
- **Memoranda as Forms with rich-text fields.** Rejected by the owner in favour of Documents with kept revisions, which reuse Versions, hashing, staleness, and the package.

## Consequences

- The product competes on how decisions get made, with proof, not on storing them. It does not try to out-build agent runtimes or editors; it competes where an Agent or a page is bound to a Requirement.
- The rules layer, long specified, is the first build of the MCP release, and the workspace's first slice follows it. Phase 2 grows by both, which pushes Teams, Slack, and the Power Platform connector later; the portal and the Organization tree keep their places.
- Agents may approve. The record must carry its proof from the first migration, the Audit package grows, and Evidence bytes in the package become a gate for any Agent judgement.
- Confirming from the emailed page in one press makes stamping easier. The measures of section 4 show it per Process, and the blind sample keeps a person's own judgement in the count.
- Small Organizations with one administrator, and those with few Cases of a kind, get Drafts and measures but not auto: they cannot meet the floor or the bound.
- Outside agents, including a person's Claude Code and an agency's own, draft and do not decide. A buyer who wants one to approve is not served until an attested manifest exists.
- Injection is the sharpest risk, and the controls keep most outside material in people's hands, so auto reaches less than its name suggests until those controls can be safely loosened.
- An auditor may refuse an Agent's approval. Nothing acts on a judgement until the permission rule names the auditors who accepted it.
- Until each build package rewrites its specification, those listed in section 12 still describe the old line; this record governs where they disagree.
