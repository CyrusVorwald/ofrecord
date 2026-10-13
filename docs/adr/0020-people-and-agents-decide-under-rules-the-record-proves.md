# ADR 0020: People and Agents decide under rules, and the record proves who did what

**Status:** Accepted, 2026-10-13. The owner set the direction and answered its questions on 2026-10-13; each answer is written into the section it governs, and the values it leaves open are `DECISIONS.md` entries, as the ADR index requires. Supersedes [ADR 0017](0017-assistant-acts-through-mcp-drafts-what-is-sensitive.md) section 9, and in its section 7 the clause "no layer makes tier 4 anything but a person's act" and the paragraph "No bypass", for Agents OfRecord runs only. Amends ADR 0017 sections 1 (the tier 4 row), 2 (who reads and sends an Agent's Draft, and the emailed page), 3 (what the record and the Audit package keep), and 4 (an act no person adopted). Amends the `DECISIONS.md` entry on the fixed rule, whose sentence "A model never decides a review or approval" no longer holds as written. Changes the README's test and positioning, the product principles, and the glossary's Agent, Assignment policy, Draft, and Run. Nothing here is built.

## Context

The README's test asked whether a feature helps an organization run a review-and-approval process an auditor will accept (README.md:5). The owner's direction of 2026-10-13 is that recording a decision is worth less than how the decision gets made, and that durable agents make this a new era. The test becomes: does it help an organization reach better decisions, faster, that it can prove? The old test survives as the last clause.

The owner also set the shape of the work. People and Agents can both do anything the product allows. An Agent proposes a Draft and a person confirms it, as Claude Code does. An Organization can add permission rules and turn on an auto mode in which Agents act without asking, within those rules. And the flows Obsidian is best at, writing, linking, finding, and structuring, are not dismissed because Obsidian is not built for agents: the question is what they become when people and Agents share them.

Three layers make the product under that test, and OfRecord has one of them:

- **The record**, the proof: append-only history, pinned Policy versions and Evidence, and an Audit package that regenerates to the same bytes ([Audit package](../audit-package.md), Determinism). Built.
- **The rules**, who and what may act and how: Drafts that wait for a person, permission rules that act, draft, or deny, layers and modes, after Claude Code (ADR 0017 sections 2 and 7). Specified and not built.
- **The workspace**, where people and Agents think, write, find, and link. Barely present: a Comment, a Policy pasted whole, and files edited in other tools ([Documents](../documents.md):3).

Each layer alone fails. Obsidian has no identity, permissions, or record, and its links resolve to the current file and cannot pin a version (`~/dev/research/obsidian/areas/08-documents-editor.md`, "Limit"). Claude Code leaves no record an auditor accepts. A record with nothing upstream is a filing cabinet that any agent platform can imitate with a log. Together they are defensible, because proof is what lets an Organization hand work to an Agent.

Today the documents and the code forbid what the owner asks. The glossary's Agent "Reads only" (glossary.md:96). An assignment policy may name an Agent on submission and acknowledgement Requirements only ([Process definition](../process-definition.md):95). ADR 0017 makes tier 4 "Only ever a Draft" and has "No bypass" (section 7), and its section 9 says a model never decides a review or approval. The engine refuses any non-person on a review or approval (`packages/engine/src/evaluate/actions.ts:92`), and the service refuses a non-person on any person-only operation (`packages/service/src/registry/execute.ts:60`). The security table's control for Agent prompt injection is "Agents propose only" ([Security](../security.md), the Agent prompt injection row).

Evidence, kept outside the repository with the atlas: the Obsidian teardown (`~/dev/research/obsidian/`, desktop 1.14.4, mapped 2026-10-11), its takeaways for OfRecord re-judged against HEAD on 2026-10-12, and the strategy reading of 2026-10-13 (`ofrecord-decision-workspace.md`) that maps Obsidian's flows, Claude Code's permission model, and these documents against the new test. ADR 0017's own evidence on Claude Code, the Claude app, Attio, Linear, Stripe, and the injection record stands.

## Decision

### 1. The test, and how it is measured

The README's test reads: does it help an organization reach better decisions, faster, that it can prove? If not, it does not belong. "Faster" is the time from a Requirement opening to its satisfaction, which `get-process-health` already reads from the history without a model ([Assisted submission](../assisted-submission.md):310). "Better" is the share of Decisions later returned, reopened, or contradicted, and the rate at which a blind person's Outcome differs from an Agent's. "Provable" is the share of Decisions whose record names who or what decided, under which rule, having read what. Baselines come from existing Cases before any Agent works on them.

### 2. Who may act

| Who | Acts as | May draft | May act |
|---|---|---|---|
| A person | themselves | not applicable | anything their Roles allow, as today |
| The Assistant (ADR 0017) | the Member who asked | anything | as ADR 0017's tiers and that Member's rules allow; never a judgement |
| An outside client: a person's Claude Code, an agency's own agent, any MCP or REST OAuth client | the Member who connected it | anything | as ADR 0017's tiers and the Member's rules allow; never a judgement |
| An Agent: run by OfRecord | its own Actor | anything its tools reach | what section 5's two keys allow, judgements included |

An outside client never decides a judgement by a rule or a mode, whatever its Member could do (owner, 2026-10-13). OfRecord sees what it served the client and not what the client's model weighed, so the act would not be provable. It drafts, and its Member confirms. A later record may admit an attested run manifest, in which the client declares its inputs by reference and hash, its model, and its tools, signed with a key the Organization registered, and the record says "declared", never "observed". API tokens and Apps never decide a review or approval, as before.

### 3. The Agent

- **Identity.** An Actor of kind `agent`, which the schema already holds (`packages/db/src/schema/tenancy.ts:20`), with its own grants, as the Check Actor has. It writes on its own channel. The record never shows an Agent's act as a person's.
- **Version.** A version fixes the Agent's goal, instructions, tools, pinned model, and the code that assembles its inputs from references. Any change saves a new version, which starts able to draft only, and its track record starts again.
- **Sponsor.** An active Member answers for the Agent. Its permissions are its tools intersected with the sponsor's live grants, as an API token's are. If the sponsor loses that authority, the Agent is suspended and an Assignment goes to the administrators.
- **Budget.** Limits per Run and per day on model use, time, acts, amounts, and open Drafts. At a limit the Run pauses and the sponsor is asked.
- **Assignment.** An assignment policy may name an Agent on any Requirement kind. The Case says whom it waits on, an Agent by its name.
- **Runs.** A Run wakes on an event, a deadline, a resolved Draft, or a Member's mention, and resumes from the Case as it stands and the fate of its earlier Drafts. Nothing depends on a model's context surviving between Runs.
- **Notes and steering.** An Agent's working notes are a Document per Case, not Evidence until a person adds them. A Member steers by mentioning it, by editing or discarding its Draft with a reason, by pausing it, or by lowering its mode. An External Participant's mention is outside text, read and labelled, never obeyed. An administrator can pause every Agent at once.

### 4. Drafts from an Agent

ADR 0017's Draft stands, with these changes for an Agent's:

- **Addressed to the people the Requirement asks**, any one of whom may confirm it, not to one owner. When the Agent alone is asked, the Draft goes to the Requirement's escalation, then the sponsor, then the administrators, skipping anyone the engine would bar. Only those people read it, by a row policy of its own. The Assistant's and outside clients' Drafts stay private to their Member.
- **Shown as the ordinary decision**, the Evidence and the engine's consequence first, the Agent's proposed Outcome and reason below them, labelled as the Agent's and citing by id. The person decides; the record keeps the Draft beside the Decision.
- **Confirmed from anywhere a person already decides.** The emailed page's decision buttons and a Teams or Slack card carry the Draft's id, so a press confirms the Draft and records whether the person changed it (owner, 2026-10-13). It adds no authority, since the person can decide there already; the page still has no separate Send. ADR 0017 kept Send off the emailed page; that line changes.
- **Never confirmed by an Agent.** Only a person's own session sends a Draft, as ADR 0017 holds.
- **Measured.** How each Draft fared, sent as is, edited, or discarded, the time from drafting to confirming, and which Evidence the person opened, so a Process shows whether its Drafts are read or stamped.

### 5. Two keys: the envelope and the permission rule

An Agent acts without a person's confirmation only when two independent keys both say it may. Either can refuse, and a refusal leaves a Draft.

- **The envelope** is part of the Process version, written by its author and verified on save. It names the operations and Outcomes an Agent may perform on named Requirements, each with `when` tests and rule tables, the same pure tests as `appliesWhen`, so the engine evaluates it without a model. The verification report names every Requirement an Agent may decide.
- **The permission rule** is ADR 0017's, in its layers: the Organization, then the Project, then the person, each lower layer only tightening. Two modes join ADR 0017's three: one in which an Organization-layer rule may let a named Agent act on named operations, and an auto mode in which, inside the envelope, the default is to act. Auto is permission rules evaluated in code. It is never a classifier. Deny still beats draft, and draft beats act.
- **What no envelope can name.** Operations that grant an exception to a Process the Organization wrote, or change who is asked, or change the rules themselves: waiving a Requirement, overriding a veto, removing a Requirement, reassigning, taking from a pool, delegating, saving a definition or a Policy, and every setting, grant, rule, and mode. The registry gains a field per operation saying whether an Agent may never do it, may draft it, or may do it inside an envelope, held by a test as ADR 0017's `assistant` field is.
- **A rule from a Draft.** An administrator may make a permission rule from a Draft, after seeing how many past Cases it would have reached. A person's repeated confirmations never become a rule by themselves.

### 6. The floor

No layer, rule, or mode loosens these. Each is a check in the service.

- Every permission rule, mode change, and Agent names an accountable Member. If that Member loses the authority, it is suspended until a current holder reaffirms it.
- Letting an Agent act on a judgement takes two people with authority over the Organization: one proposes the rule, another confirms it as a Draft (owner, 2026-10-13). An Organization with one administrator stays at Drafts.
- Separation of duties binds the Agent, its sponsor, and the rule's setter as deciders. An Agent never decides a Case any of them started or where `distinctFrom` bars them. Agents that share a sponsor or a pinned model count as one decider toward a count of distinct deciders.
- An Agent never changes rules, modes, budgets, grants, or settings, and never confirms a Draft, its own or another's.
- An Agent's act rests only on values a person supplied or confirmed. A value an Agent itself wrote, if read for a judgement, makes the act a Draft.
- A Run that read outside text cannot decide a judgement (section 8).
- Some Outcomes stay Drafts under every layer in the first release, and waiving and overriding are never an Agent's (owner, 2026-10-13); `DECISIONS.md` names the Outcomes.
- No proof, no act: the act and its record commit together under the Case lock, or neither does.
- The deployment profile sets a ceiling for Agents, as it caps Checks, and boundary shapes start it at its lowest.

### 7. What the record keeps

One append-only row per Agent act, written in the act's transaction. The history entry, Decision, Evidence, Attribute value, or Comment points to it, as each points to a sent Draft today. It keeps:

- who: the Agent and its version, the sponsor, the channel, the person who confirmed, if one did;
- how: confirmed as is, confirmed after edits, or acted under a rule; the Draft and its route; the times;
- the two keys: the envelope's Process version, id, text then, and author; the permission rule's layer, id, version, text then, setter, accountable Member, and second confirmer; each test with the value it read; the mode and ceiling in force;
- what it read: every source by id, Version, and hash, whether it was outside text, whether an Agent last wrote it, and the Case version read;
- what it produced: the operation, the input's hash, the history entry, and the reason with its authorship;
- the guards: the budget left and whether the act was in a blind sample.

It keeps references and hashes, not verbatim prompts: verbatim prompts would store outsiders' text, and the references let an auditor rebuild what was read. The roadmap's "prompts and outputs verbatim" changes to that.

The engine renders every Agent act as a sentence that names the Agent and its version, the Outcome, the mode, the envelope and its author, and the permission rule and its setter. The Audit package adds the decider, envelope, rule, and mode to each Decision, the Agents to its Actors, a section of Agent acts beside the automated checks, the permission rules in force at the package's instant, and every Draft's fate: sent as is, edited, discarded with its reason, stale, or superseded. A proposal a person overrode is part of how the decision was made. The package stays byte-identical across runs. Evidence bytes in the package come before any Agent decides a judgement, since an auditor must be able to see what the Agent read.

An Agent's act reopens as a fixed rule's does: a change to a fact or Evidence Version it read supersedes it and reopens the Requirement for people, whatever the impact policy, since it holds no person's judgement to keep.

### 8. Earning the right to act, and injection

- **Proving.** Before a permission rule lets an Agent act on a Requirement, the Agent drafts there and is scored: its proposed Outcome against the Outcome a person records blind at the same Case version. A wrong approval and a wrong return are counted apart, since a wrong approval may move money or access. The Agent's proposal is withheld from the people deciding in a blind sample while it proves itself, as a `decide` Check is sampled ([Assisted submission](../assisted-submission.md), Proving). The bound and the sample rate are `DECISIONS.md` values.
- **Trying a rule first.** A permission rule runs as a dry run, then against closed Cases read as of their decision times, and says how many it would have decided and where people decided otherwise.
- **Stopping.** An Agent whose agreement falls is dropped back to drafting and its sponsor is asked.
- **Per Process.** Agents deciding judgements is a per-Process opt-in, off by default, named in the Process version's verification report. OfRecord does not turn it on for a customer until that customer's auditors have accepted it (owner, 2026-10-13); `DECISIONS.md` holds the bar.
- **Outside text makes a Draft.** Text from outside the Organization taints the Run that read it: an External Participant's answer, text extracted from a Document from outside, a value a public registry set, and a Check answer that read any of these. A tainted Run drafts its judgement and the Draft says it read outside text. A Requirement may loosen this only by the two-person route, and the record says so (owner, 2026-10-13). This keeps vendor quotes, subrecipient reports, and audit results in people's hands; auto reaches values people typed and judgements over the Organization's own text.
- **The steering probe is a tripwire.** A hit forces a Draft; a miss proves nothing.
- **Reads are limited to the addressee.** An Agent reads as itself, so a Draft addressed to a person cites only what that person may read, checked when it is made and when it is opened; anything else reads "Source unavailable". Citations are by id, never matched text, and a quoted passage must equal the cited span, checked by code.

### 9. Boundary profiles

A boundary install calls nothing outside its boundary and may have no model. It keeps everything that needs no model: permission rules and Drafts, the floor, the record, typed references, filters, and the fixed rule. Its own agent may connect inward as an outside client once the Organization allows it, and drafts. A hosted Agent needs a text endpoint the profile authorizes. "Faster" is weaker there; "provable" is whole.

### 10. The workspace

The workspace takes Obsidian's flows into the Case, bound to its Requirements, and nothing outside a Case, Record, or Policy:

- **References both ways.** A reason, Comment, or page cites a Policy version span, an Evidence Version span, or a Decision by id and version, and the cited item lists everything that cites it, counted over what the reader may read. Links stay pinned to the version cited, which Obsidian cannot do.
- **Questions that replay.** Filters by Attribute value, and every question asked toward a Decision stored with its filter, instant, and the rows it returned, so it can be asked again as of then.
- **Working text.** Memoranda, determinations, analyses, and minutes are authored pages kept as Documents, not as Forms with rich-text fields (owner, 2026-10-13). A page is written on the server, revision by revision, each revision kept with its author spans, person or Agent. Freezing it makes a Version only when every reference resolves and every quotation equals what it cites; the Version is then Evidence like any other. One writer at a time with an Agent's suggestions comes first; several writers at once later. It is soft data until frozen, so it needs no Case lock, and it never becomes a Decision by itself.
- **Files for outside agents, later.** A Case's material may be exposed to an outside agent as resources and, later, as a folder it pulls; every change it makes comes back as Drafts. Files never become the record's source of truth, nothing merges silently, and an embed never shows a later version than the one cited.

### 11. Phasing

Gateway first, hosted Agents second (owner, 2026-10-13).

1. **With the first MCP release (Phase 2):** ADR 0017's core (Drafts, rule layers and its three modes, the client list, the channel on every write, provenance), the Agent Actor with its sponsor and version, routed Drafts, the registry field of section 5, and the Agent act row from its first migration, since an insert-only table cannot gain values for rows already written.
2. **Then the workspace's first slice:** typed references and the lists of what cites an item, filters and replayable questions, and working text with one writer and an Agent's suggestions. None needs a model.
3. **Then the fixed rule,** by its own record, as its `DECISIONS.md` entry requires: auto with no model, usable in boundary installs.
4. **Then hosted Agents acting,** once text completion lands (Phase 3): on submissions and acknowledgements first, then one review Requirement after it has proved itself. Importing historic trackers as closed Cases leads Phase 3, since it gives the baselines of section 1.

### 12. Where the documents change

Now, with this record: README.md (the test, the positioning, what it is not, how it works, the closing line); [Product principles](../product-principles.md) (the opening line, principles 4 and 11, and a principle 12); the glossary's Agent, Assignment policy, Draft, Run, and the new Envelope, Permission rule, Mode, and Sponsor; the [roadmap](../roadmap.md)'s MCP, Agents, documents, and authoring lines; [Documents](../documents.md):31; the [security](../security.md) row on Agent prompt injection; ADR 0017's status line; the `DECISIONS.md` entry on the fixed rule and a new entry for this record's values.

In the package that builds each, written first as the other plans do: ADR 0017's section 1 tier 4 row, section 2's Draft owner and emailed page, section 3's package lines, and section 4's labels; [Process definition](../process-definition.md):95 and its `non-human-judgement` finding, and its count of distinct deciders (:82, :171); [Tenancy and authorization](../tenancy-and-authorization.md) for Agent grants and the Draft row policy; [API and MCP surface](../api-surface.md) for the safety tiers, the new operations, and the registry field; [Case model](../case-model.md) for an Agent's authority; [Audit package](../audit-package.md) for its new sections; [Data model](../data-model.md) for the new tables; [Deployment profiles](../deployment-profiles.md) for the Agent ceiling; [Client architecture](../client-architecture.md) for the decision panel and working text; and the code paths named in Context.

## Alternatives considered

- **Keep ADR 0017's line: Agents read, people write.** Rejected by the owner. It leaves the product a filing cabinet for decisions made elsewhere, and the work moves to tools that keep no proof.
- **Let outside clients decide under a rule.** Rejected for now. OfRecord cannot observe what an outside model read, so the record could not prove the act. An attested manifest may change this by its own record.
- **A classifier as auto mode,** as the Claude app's Auto is. Rejected: a model judging a model's act is neither deterministic nor provable, and ADR 0017's evidence shows it is the default the regulated buyers' presets turn off.
- **One key: the permission rule alone.** Rejected. The Process author, who answers for the rules a Case runs under, must name what an Agent may do there; two keys held by different people catch drift in either.
- **Record an Agent's act as its sponsor's or confirmer's.** Rejected: a false record. ADR 0017 attributes the Assistant to the person because the person asked in that turn; an Agent acts on its own schedule.
- **Keep verbatim prompts in Runs.** Rejected: they store outsiders' text in the record; references and hashes rebuild what was read without it.
- **Memoranda as Forms with rich-text fields** ([Documents](../documents.md):31). Rejected by the owner in favour of Documents with kept revisions, which reuse Versions, hashing, staleness, and the package.

## Consequences

- The product competes on how decisions get made, with proof, not on storing them. It does not try to out-build agent runtimes or editors; it competes where an Agent or a page is bound to a Requirement.
- The rules layer, long specified, becomes the first build of Phase 2, and the workspace's first slice follows it. The portal and the Organization tree keep their places.
- Agents may approve. The record must carry its proof from the first migration, the Audit package grows, and Evidence bytes in the package become a gate for any Agent judgement.
- Small Organizations with one administrator, and those with few Cases of a kind, get Drafts and measures but not auto: they cannot meet the floor or the bound.
- Outside agents, including a person's Claude Code and an agency's own, draft and do not decide. A buyer who wants one to approve is not served until an attested manifest exists.
- Injection is the sharpest risk, and the controls keep most outside material in people's hands, so auto reaches less than its name suggests until those controls can be safely loosened.
- An auditor may refuse an Agent's approval. The opt-in is per Process and gated on that answer.
