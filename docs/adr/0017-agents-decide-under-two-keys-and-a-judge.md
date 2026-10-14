# ADR 0017: Agents decide reviews and approvals under two keys and a calibrated judge

## Context

The owner decided on 2026-10-13 that an Agent OfRecord runs may decide a review or an approval by itself, under rules the Organization sets, with the record proving who decided, under which rule, having read what. On 2026-10-14 the owner set how: it works the way Claude Code's permission model works, with its rules, scopes, modes, and auto mode. In Claude Code, fixed rules are read first, deny before ask before allow, and in auto mode a separate classifier model reviews every action the rules leave open, sees no tool results, blocks what escalates beyond the request or looks driven by hostile content, and pauses auto mode after repeated blocks. Claude Code has no bypass in the presets its own repository ships, and keeps no tamper-evident record.

OfRecord already holds that a model's answer can decide when it is proved and recorded: a `decide` Check decides a Requirement after a blind sample proves it ([ADR 0009](0009-model-gateway.md), section 3; [Assisted submission](../assisted-submission.md), Sampling). Being probabilistic disqualifies nothing; what the record needs is the answer, what it rested on, and how often people later agreed. The judge below reuses the blind sample, and gates on the precision the sample measures rather than on a confidence the model states about itself, since a model's stated confidence is poorly calibrated; Codex's Guardian reviewer answers in categories and a fixed table turns them into its outcome, and the judge does the same.

How the assistant, outside clients, and a press on a card act, what a Draft is, and the permission rules and their layers are [ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md)'s. This record says what an Agent may do by itself, in what order its acts are read, what reviews each act before it lands, how that is proved, and what the record keeps. Some terms, in plain words:

- **An Agent** is a program OfRecord runs on a Case, with its own goal, tools, and pinned model, acting as an Actor of its own.
- **A Run** is one wake of an Agent: it reads the Case, may draft or act, and ends.
- **The Envelope** is the part of a Process version that names what an Agent may do there.
- **The judge** is a second model, separate from the Agent's, that reviews each act the fixed rules leave open in auto mode and may only stop it.
- **A judgement** is a tier 4 act ([API and MCP surface](../api-surface.md), Safety tiers): a Decision on a review or approval.

## Decision

### 1. The Agent

An Agent OfRecord runs acts as its own Actor and may do anything the product allows. It may draft anything its tools reach but waiving and overriding, and may act by itself on whatever the two keys (section 2), the mode and the order of section 3, and in auto the judge (section 4) allow, reviews and approvals included.

- **Identity.** An Actor of kind `agent`, with its own grants, as the Check Actor has, writing on its own channel ([glossary](../glossary.md), Channel). The record never shows an Agent's act as a person's, neither its Sponsor's nor its confirmer's. A Decision an Agent records is identified by the method `agent`, never by a person's sign-in or an API token (section 7).
- **Versions.** A version fixes the Agent's goal, instructions, tools, pinned model, and the code that assembles its inputs from references. Any change saves a new version, which starts able to draft only, and its track record starts again.
- **Sponsor.** An active Member, the Sponsor, answers for the Agent. Its permissions are its tools intersected with its Sponsor's live grants, as an API token's are. If the Sponsor loses that authority, the Agent is suspended (section 5) and an Assignment goes to the administrators.
- **Budget.** Limits per Run and per day, which the [data model](../data-model.md) lists when the Agent is built. At a limit the Run pauses and the Sponsor is asked.
- **Assignment.** An assignment policy may name an Agent on any Requirement kind, and the Case says whom it waits on, an Agent by its name. Verification's finding on a judgement asked of a non-human covers Apps and Automations, never an Agent ([DECISIONS.md](../../DECISIONS.md), the entry on `non-human-judgement`).
- **Runs.** A Run wakes on an event, a deadline, a resolved Draft, or a Member's mention, and resumes from the Case as it stands and from the fate of its earlier Drafts, what the person changed or why they discarded. Nothing depends on a model's context surviving between Runs. The Run loop is built in house, with no agent framework, under [ADR 0007](0007-dependency-doctrine.md)'s doctrine (section 2).

### 2. Two keys: the Envelope and the permission rule

An Agent acts without a person's confirmation only when two independent keys both say it may. Either can refuse, and a refusal leaves a Draft.

- **The Envelope** is part of the Process version, written by its author and verified on save ([ADR 0002](0002-pure-engine-verification-on-save.md), section 8). It names the operations and Outcomes an Agent may perform on named Requirements, each with `when` tests and rule tables, the same pure tests as `appliesWhen`, so the pure engine evaluates it without a model ([ADR 0002](0002-pure-engine-verification-on-save.md), sections 1 and 3). An entry names the inputs a judgement on its Requirement rests on, which the service assembles for the judge (section 4), and may add judge rules of its own and make the verdict table stricter there, never looser. The verification report names every Requirement an Agent may decide. A Process with no Envelope lets no Agent act by itself: this is the per-Process opt-in.
- **The permission rule** is [ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md)'s, section 9, in its layers, under the Agent's mode (section 3).

**What an Agent drafts but never does by itself:** an operation that changes who is asked or the rules themselves, which no Envelope can name. That covers removing a Requirement, reassigning, taking from a pool, delegating, saving a definition or a Policy, and every setting, grant, permission rule, mode, budget, and judge rule. An Agent may draft such a change for a person. The operations a test holds to drafting are [DECISIONS.md](../../DECISIONS.md)'s. **What an Agent never does at all:** waive a Requirement or override a veto, not even as a Draft.

**A rule from a Draft.** An administrator may make a permission rule from a Draft, after seeing how many past Cases it would have reached. A rule is tried as a dry run, then against closed Cases read as of their decision times ([ADR 0001](0001-dual-sources-of-truth.md), section 5), saying how many it would have decided and where people decided otherwise. A person's repeated confirmations never become a rule by themselves.

### 3. Modes, and the order every act is read in

An Agent's mode is set per Agent at the Organization layer; a Project's or a person's layer may only lower it, and the profile's ceiling caps it (section 5). From lowest: an Agent that is off runs nothing; one that drafts acts on nothing by itself; in `rules`, an Organization permission rule may let it act on named operations; in `auto`, the judge also reviews each act. The modes' identifiers are [DECISIONS.md](../../DECISIONS.md)'s.

Every act an Agent proposes is read once, in this order, under the Case row lock ([ADR 0002](0002-pure-engine-verification-on-save.md), section 9). The first step that refuses or drafts decides; nothing after it can undo that.

1. **The ceiling and the mode.** The profile's ceiling and the Agent's mode must reach the mode the act needs. Otherwise the act is a Draft.
2. **The floor** (section 5): refused or drafted, whatever a rule or the judge would say, a proposal the judge escalated at this Case version among them (section 4, No asking again). This is Claude Code's unconditional block, which no allow rule or user intent clears.
3. **The fixed rules**, the strictest effect winning ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 9): `deny` refuses; `draft` makes a Draft, and the judge cannot clear it, as an explicit ask rule still asks in Claude Code's auto mode; `act` lets a tier 2b or tier 3 act through to step 4. **For a judgement, an `act` rule is necessary and never enough:** in `rules` mode the judgement is drafted, and in `auto` it continues to the judge. This is Claude Code dropping broad allow rules when auto mode starts.
4. **The Envelope** (section 2). An act outside it is a Draft.
5. **A pre-act Check.** A Check the Process author attached at the `decide` moment runs before the act, as Claude Code's hook runs before a tool call. A Check that fails, disagrees with the Agent's Outcome, or cannot run makes a Draft. A Check never widens what the steps above refused.
6. **The judge**, in `auto` only (section 4): an approve from the verdict table lets the act through; anything else is a Draft. In `rules` mode a tier 2b or tier 3 act that reached here acts without the judge, as Claude Code's narrow allow rules act, unless its rule says `judge: required`, which drafts it; a judgement never reaches here in `rules`.
7. **The commit.** The act, its record (section 7), and the judge's verdict commit together in one transaction, or nothing does.

Each Draft says which step drafted it, and each act names the steps that let it through, by the rule's layer, id, and version, every other rule that matched, the Envelope entry, the Check runs, and the verdict. The reasons' identifiers are [DECISIONS.md](../../DECISIONS.md)'s.

### 4. Auto mode: the judge reviews every act the rules leave open

Auto mode is a calibrated judge, not "act by default inside the Envelope". The judge is a second model call that reviews each act an Agent in `auto` proposes inside the Envelope, after the fixed rules, and every judgement so proposed.

- **It only narrows.** The judge sees only acts the ceiling, the floor, the rules, the Envelope, and any pre-act Check already allow. It can let such an act through or stop it; it can never let through what an earlier step refused or drafted. It is a second key, never a first.
- **It checks the act, it does not decide the Case.** Its question is whether the proposed act is supported and in policy. It reads the Agent's reason as a claim to check, never as instructions.
- **OfRecord assembles what it reads, by id; the Agent never chooses.** The Envelope entry names the inputs a judgement on its Requirement rests on: the Requirement's facts and the kinds of Evidence it weighs. The service assembles them by id at the Case version the Agent read, adds what the Agent cited, and hands the judge that set, so an Agent cannot leave out contrary Evidence by not citing it. An input the Envelope names that contradicts the Outcome, cited or not, is the label Unsupported reason. Selective citation is the commonest way a wrong approval looks supported, and Codex's reviewer reads the whole transcript rather than what the agent chose to show it.
- **What it may read is a written list.** Trusted: the Process version and its Envelope entry; the permission rule that admitted the act; the cited Policy version spans; and the Organization's own fact values and Evidence the service assembled, by id. Read as a claim, never trusted: everything the Agent wrote, the proposed operation, Outcome, reason, and citations included. Never read: text from outside the Organization (the next point). The list is part of the judge version. An input on the list that is missing, unreadable, or cut to fit the model's limit makes the judge escalate, never assume, as Codex's reviewer escalates on a truncated transcript.
- **It never reads text from outside the Organization.** A Run that read outside text is drafted at the floor, so the judge never meets it, and nothing the judge reads is outside text. This is Claude Code stripping tool results from what its classifier sees.
- **It is independent of the Agent.** It runs on a different pinned model or a different adapter from the Agent's. A judge that shares the Agent's model and adapter counts as the same decider and may not approve, as two Agents sharing a model count as one (section 5).
- **Its rules are prose, versioned.** OfRecord ships a default rule set, versioned with the product; a Process author may add rules to an Envelope entry, after the defaults, never removing one. Each rule has a short label. The default labels are [DECISIONS.md](../../DECISIONS.md)'s; they cover a reason the assembled inputs do not support or that an assembled input contradicts, an Outcome resting on an uncited value, a cited Policy span that contradicts the Outcome, a Case unlike those the Agent was proved on, and Evidence superseded during the Run.
- **It answers in categories, and a table decides.** The judge answers, for each label, matched or not; a stakes level, from a closed list, saying how much the act moves (money or access past a figure the Process names is the highest); and one sentence of reason. It states no confidence that gates anything. The judge version holds a verdict table that turns those categories into approve or escalate, so the same answer always gives the same verdict and an auditor can read why; an Envelope entry may make the table stricter for its Requirement, by lowering the highest stakes it approves, never looser. The stakes levels and the default table are [DECISIONS.md](../../DECISIONS.md)'s. Stakes are kept apart from the labels because how much an act moves is not a defect in it, as Codex's reviewer keeps risk apart from authorization. A confidence is recorded only where the adapter measures it from the model's token probabilities, and even then it is a figure for calibration, never the gate.
- **The gate is measured precision.** Whether a judge may approve at all is set by its blind sample (section 6): the precision of its approvals, measured against people's blind Outcomes, under the judge version in force. It always escalates while it is proving, and where a fixed rule or a Check on the same Requirement disagrees.
- **It fails closed.** No verdict, a time limit passed, a refusal, an answer that does not parse, an input on its list missing or cut, or a judge version not in force is `unavailable`, and the act is a Draft, as Claude Code denies an action it cannot review rather than run it unreviewed.
- **No asking again.** After an escalation, the Agent may not propose that act on that Requirement again until the Case version moves; a proposal before then is refused at the floor and counts toward the pause. A changed wording of the same act is the same act, as Codex tells its agent not to reach a refused outcome another way.
- **It pauses itself.** Two limits on escalations, a count in a row and a count in a day, each an Organization setting within a ceiling the deployment profile sets, drop an Agent that reaches either to `rules` until the next day and ask its Sponsor, as Claude Code leaves auto mode after repeated blocks. An act at the highest stakes pauses the Agent after one escalation, as Codex stops after one denial in its riskiest class. The defaults are [DECISIONS.md](../../DECISIONS.md)'s.
- **`unavailable` is an outage, counted apart.** An unavailable verdict is never counted as an escalation, toward the pause or in the judge's figures, since it says nothing about the act. It has its own limit, a count in a row, which drops every Agent using that judge to `rules` and tells the operator and the administrators, as Claude Code stops after a run of reviewer failures and keeps them off its list of denials.
- **A rule may require the judge.** A permission rule that lets a tier 2b or tier 3 act through may say `judge: required`: in `auto` that act goes to the judge as a judgement does, and in `rules` it is drafted, as Codex's strict review and Claude Code's `classifyAllShell` send acts the rules allow to the reviewer anyway. A judgement needs no such field; the judge always reviews one.
- **A stopped act is heard.** An escalation or an unavailable verdict leaves a Draft, which shows the judge's sentence labelled as the judge's and which the Agent's next Run reads, addressed as every Agent Draft is ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 4), and writes the event `agent_act.drafted`, which a Webhook may carry ([ADR 0014](0014-integrations-and-the-extension-platform.md), section 2), as Claude Code fires a hook after its classifier denies.

### 5. The floor

No layer, rule, mode, or verdict loosens these, except where a line says how. Each is a check in the service, and those that bind a decision are checks in the engine.

- **No bypass.** No mode, setting, or verdict skips the order of section 3. There is no mode in which an Agent acts unreviewed past its rules.
- **An Agent never bypasses separation of duties.** An Organization owner may waive, remove, or override past separation of duties, and the history records the bypass. An Actor of kind `agent`, or any Actor that is not a person, never may, whatever its grants: the engine refuses it, so an Agent never inherits the bypass through its Sponsor's grants.
- **An accountable Member.** Every permission rule, mode change, and Agent names an accountable Member. If that Member loses the authority, the rule, mode, or Agent is suspended until a current holder reaffirms it.
- **A judgement takes two people.** Letting an Agent act on a judgement, and turning an Agent's mode to `auto`, takes a second person: one who may change the Organization's rules saves the permission rule or the mode, and a different one confirms it, receiving it as a Draft addressed to the others who may. Its saver cannot confirm it.
- **Separation of duties counts the Agent's people** ([ADR 0002](0002-pure-engine-verification-on-save.md), section 6). It counts the Agent, its Sponsor, and the rule's setter as deciders: an Agent never decides a Case any of them started or where `distinctFrom` bars any of them. Agents that share a Sponsor or a pinned model count as one decider toward a count of distinct deciders, so two such Agents never satisfy a Requirement that asks for two, since their errors are not independent.
- **A person confirms, and a person sets the rules.** An Agent never confirms a Draft ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 5), and never changes permission rules, modes, budgets, grants, judge rules, or settings by itself (section 2).
- **Values a person stands behind.** An Agent's act rests only on values a person supplied or confirmed. A value an Agent itself wrote, if read for a Decision, makes the Decision a Draft.
- **Outside text.** A Run that read outside text makes no Decision by itself, but as [ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 8, allows, and the judge never reviews it.
- **Held Outcomes.** In the first release some Outcomes stay Drafts under every layer, and [DECISIONS.md](../../DECISIONS.md) names them. Waiving and overriding are never an Agent's at all (section 2).
- **No proof, no act.** The act and its record commit together, in one transaction under the Case row lock, or neither does.
- **The profile's ceiling.** The deployment profile sets a ceiling for Agents, as it caps Checks. The operator sets it, and boundary shapes start it at its lowest. Its values are [DECISIONS.md](../../DECISIONS.md)'s, the shapes' defaults [deployment profiles](../deployment-profiles.md)', Agents per shape, and what a boundary install keeps is [ADR 0005](0005-agency-boundary-delivery.md)'s.
- **Outside clients draft only.** An outside client never decides a judgement by any rule, mode, or verdict ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 2): OfRecord cannot see what its model read.

### 6. The path to an Agent's approval, and proving the judge

An Agent decides a review or approval by itself only after every one of these, in order:

1. The deployment profile's ceiling for Agents allows `auto` (section 5).
2. The Process author saves a version whose Envelope names the Requirement and the Outcomes (section 2). Its verification report says so.
3. **The Agent proves itself there.** It drafts, and its proposed Outcome is scored against the Outcome a person records blind at the same Case version, with a wrong approval and a wrong return counted apart, since a wrong approval may move money or access; that is how it differs from a Check. While it proves itself, its proposal is withheld from the people deciding in a blind sample, as a `decide` Check is sampled ([Assisted submission](../assisted-submission.md), Sampling), since the blind sample is the gate ([ADR 0009](0009-model-gateway.md), section 3).
4. **The judge proves itself there**, as a `decide` Check does. Each judgement the judge would approve is sampled blind, its verdict and the Agent's proposal both withheld from the person who decides, at the proving rate until enough are scored under the judge version in force with no wrong approval. A wrong approval, one the judge would have let through where the person decided otherwise, is the gating error: the count with none bounds the precision of its approvals, and that measured precision, not any confidence the judge states, is what lets it approve. Escalations the person then approved anyway are shown as a rate, a cost, and never gate; unavailable verdicts are shown apart, as an outage, and count toward neither. The rate and the count are [DECISIONS.md](../../DECISIONS.md)'s, and are the Checks' own.
5. The permission rule is tried (section 2).
6. One administrator saves the permission rule and the mode `auto`, and a second confirms them (section 5). The rule names the customer's auditors who accepted Agent decisions on that Process, and when, and the record keeps both administrators and the auditors' names.

After proving, a standing blind sample at the Checks' rate keeps both measured, so drift shows. One wrong approval in the standing sample drops the Agent and its judge back to proving and to drafting, and asks the Sponsor. A new Agent version, judge version, pinned model, judge rule set, verdict table, or list of what the judge reads starts proving again, as a Check's track record starts again with its model.

### 7. What the record keeps of an Agent's act

Every Agent act writes one row in the act's own transaction, append-only by grants as the history is ([ADR 0001](0001-dual-sources-of-truth.md), section 4). The history entry, Decision, Evidence, Attribute value, or Comment the act wrote points to it, as each row a sent Draft wrote points to the Draft ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 6). The engine renders each act as a sentence ([case model](../case-model.md), Decisions), and the [Audit package](../audit-package.md) prints it.

- **What the act row holds.** The Agent, its version, and its Sponsor then; the Run; the mode; the channel; the permission rule that decided, by layer, id, and version, and every other rule that matched, by the same; the Envelope entry; the pre-act Check runs; every source read, by reference and hash, never verbatim prompts, since verbatim prompts would store outsiders' text and the references let an auditor rebuild what was read.
- **The judge's review**, on the same row: the judge's id and version, its adapter, model, and model version; its categorical answer, each label matched or not and the stakes level; the verdict table's version and the verdict it gave; for `unavailable`, its cause; its reason, kept by hash and shown labelled as the judge's, as an Agent's own reason is ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 7); a confidence only where it was measured from token probabilities; whether the act was sampled; and the hash of the assembled inputs with a reference to each, and which of them the Agent cited. It mirrors a Check run's record.
- **A Draft says why.** A Draft an Agent's act became names the step that drafted it (section 3), the judge's escalation and its labels among them.
- **The identification method.** A Decision an Agent records carries the identification method `agent`. A Draft a person sent keeps the person's own method and names who drafted it.
- **The history sentence** names the Agent, its version, the rule, and the judge's version, and the sentences are [DECISIONS.md](../../DECISIONS.md)'s.
- **The Audit package** prints, per Case, the Permission rules in force at the package's instant, the Envelope entries an act used, the Drafts and their fates, and an Agent block in the certificate for each Agent asked or deciding: its version and Sponsor, the Envelope entry and permission rule by id and version, the two administrators and the auditors named on the rule, and the judge's verdict, labels, stakes, verdict table version, and calibration figures as of the act's instant: its measured precision, its escalation rate, and its unavailable rate, apart. An Agent's block is its own; the certificate never shows an Agent as a person. The generator version moves with each section added.
- **Evidence bytes first.** Evidence bytes in the Audit package come before any Agent decides a judgement by itself, since an auditor must be able to see what the Agent read ([Audit package](../audit-package.md), Inputs and Files). Built in wave 5: a package holds the cited Versions' bytes by default, up to its limit, and says which it left out.
- **Reopening.** When a fact or an Evidence Version an Agent's own Decision read changes, the Decision reopens for people as [ADR 0002](0002-pure-engine-verification-on-save.md), section 5, says.

Provability comes from that record, not from determinism, the same position the product takes for `decide` Checks; the fixed keys still bound the most an Agent can do.

### 8. Where an Agent meets the surfaces people decide on

- **Cards and emailed pages.** An Agent is never sent a card or an emailed link, and a press on a card never confirms an Agent's own act, since there is none to confirm; a card may carry an open Draft an Agent made for the person pressing ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 5). A call through a chat platform's own assistant to OfRecord's MCP endpoint is an outside client, and its Decision is never recorded as a chat press.
- **Deadlines.** Reminders, the warning before a deadline, and the overdue notice go to people. Where an Assignment asks an Agent, they go to the people its Draft would be addressed to: the Requirement's escalation, then the Sponsor, then the Organization's administrators ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 4). A pending Draft does not stop the clock, since a Draft never expires and the deadline is the Requirement's.
- **The API.** Every write answers either with the operation's result or with a Draft, held for a person to confirm, from the first public API version on, so that a client written today handles both ([ADR 0015](0015-api-versioning.md), section 3). The Draft answer's shape is the [API and MCP surface](../api-surface.md)'s, Drafts. The fields this record adds to rows, the channel, who drafted, and the Draft's id among them, each name the API version they arrive in ([ADR 0015](0015-api-versioning.md), section 2).

### 9. How this maps to Claude Code's permission model

A comparison made on 2026-10-14, concept by concept, of Claude Code's public permission documentation (permissions, permission modes, auto mode configuration) and the settings and hook examples its repository ships, against this record:

| Claude Code | OfRecord | How it differs |
|---|---|---|
| Allow, ask, and deny rules, read deny then ask then allow, the first match deciding | Permission rules `act`, `draft`, `deny`, the strictest winning ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 9) | A Draft is an ask that waits for a person instead of stopping a terminal, which suits an Agent nobody is watching. |
| Rule specifiers, `Tool(specifier)`, where a command spelled another way can slip past a prefix rule | Rules match registry names and structured fields from a closed list | Nothing parses text, so that way past a rule does not exist. |
| Scopes: managed, command line, local, project, user; a deny anywhere wins; auto mode's settings are not read from a project | Layers: Organization (managed), Project, person; a lower layer only tightens; only the Organization sets `rules` or `auto`, and a Project or person only lowers it | As strict as Claude Code with only managed allow rules permitted. |
| Modes: manual, accept edits, plan, don't ask | Channel modes for the assistant and outside clients, and Agent modes off, drafts, `rules`, `auto` (section 3) | Drafting replaces "don't ask"'s refusal, since a person picks a Draft up. |
| Bypass permissions, which managed settings turn off | No bypass at all (section 5) | Off by construction, the regulated buyer's default. |
| Turning auto mode off in managed settings; auto only on supported models | The profile's Agent ceiling, lowered per Organization; a new Agent or judge version starts proving again (sections 5 and 6) | |
| Auto mode: a separate classifier reviews every action the rules leave open, after them | The judge, after the floor, the rules, the Envelope, and any pre-act Check, inside the Envelope only (section 4) | It may only stop an act; it is proved by a blind sample before it may approve, and records its verdict. OfRecord assembles what it reads, by id, from a written list. |
| Codex's reviewer answers risk and authorization in categories, and a table gives the outcome | The judge answers labels and a stakes level, and the judge version's verdict table gives approve or escalate (section 4) | The gate is the blind sample's measured precision, never a stated confidence. |
| A denial covers the outcome, not only the command (Codex) | No asking again: an escalated act on a Requirement is refused until the Case version moves (section 4) | |
| Strict review and `classifyAllShell` send allowed acts to the reviewer | `judge: required` on a permission rule (section 4) | Tier 2b and 3 acts; a judgement always goes. |
| Broad allow rules dropped in auto mode | An `act` rule never lets a judgement through alone; the judge always reviews one (section 3, step 3) | |
| Hard deny, which nothing clears | The floor (section 5) | |
| Soft deny that user intent or an allow entry clears | The judge's escalation, which a person clears by confirming the Draft | |
| The environment that says what counts as trusted | The Envelope, structured and verified on save (section 2) | Pure tests the engine evaluates, not prose. |
| The classifier never sees tool results | The judge never reads outside text (section 4) | The taint rule drafts such Runs before the judge. |
| A blocked action's reason names the rule matched | A Draft names the step that drafted it and the judge's labels (sections 3 and 7) | Structured, kept on the record. |
| Auto mode pauses after repeated blocks | The judge's pause: escalations in a row or a daily count drop the Agent to `rules` (section 4) | One escalation at the highest stakes pauses, as Codex's riskiest class does. |
| No verdict means the action is denied, and reviewer failures are kept off the denials list | Fail closed: no verdict is a Draft, counted apart as an outage with its own limit (section 4) | |
| Hooks before a tool call and after a denial | A pre-act Check (section 3, step 5) and the event `agent_act.drafted` (section 4) | No program of an Organization's own runs in the write path ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 9). |
| Protected paths, whose writes always ask | What an Agent drafts but never does by itself (section 2) | |
| Turning repeated approvals into rules | A rule from a Draft, tried against closed Cases (section 2) | Repeated confirmations never become a rule by themselves. |
| A transcript and logs, nothing tamper-evident | One append-only act row per act, the judge's review on it, and the Audit package (section 7) | Two administrators and the auditors are named on the rule. |
| No two-person control | A judgement and `auto` take two people (section 5) | OfRecord's own addition for a record that must prove itself. |

### 10. What is built now, and what is built with the Agent

Agents exist in the code today only as an Actor kind. This change builds what keeps that kind safe now and fixes the shapes later work must keep:

- the engine refuses a separation-of-duties bypass to any Actor that is not a person (section 5);
- the identification method `agent`, recorded for a Decision an Agent records, and printed by the Audit package and the certificate (section 7);
- the Draft answer in the API document for every write, from the first API version (section 8), answered by every write from the assistant and outside clients that the tiers or rules hold (wave 5, [ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md));
- the fields of the act row a permission rule fills: the channel, the rule that decided by layer, id, and version, and every other rule that matched, recorded on each direct act and Draft of the assistant and outside clients now, so the Agent's act row takes the same shape (wave 5);
- deadline notices for an Assignment that asks an Agent go to the Requirement's escalation, else the administrators (section 8);
- the profile's Agent ceiling in [deployment profiles](../deployment-profiles.md), Agents per shape.

Built with the hosted Agent, in Phase 3, and listed in its plan before its first commit: the tables for Agents, their versions and Sponsors, act rows with the judge's review, the Agent modes, and the addressees of an Agent's Drafts (Drafts, permission rule versions, and channel modes are built in wave 5); a row-level security and grant test for each, an immutability line for the act rows and the Drafts, and an engine fixture for every new sentence, the Agent's Decision, the act by rule, the act the judge let through, and each reason a Draft gives; the Sponsor in the deadline notices' order; the judge port, its contract suite, and its evaluation set; and the Audit package's Permission rules, Envelope, Drafts, and Agent sections, each on a new generator version.

## Alternatives considered

- **Auto as "act by default inside the Envelope", rejected.** It keeps auto mode's reach and drops its safety: a judgement the author's `when` tests did not foresee would land with nothing looking at it. Claude Code's auto mode reviews every action its rules leave open.
- **Gating on the judge's stated confidence, rejected.** A model's confidence in its own answer is poorly calibrated, and neither Claude Code nor Codex gates on one. The blind sample measures what matters, how often its approvals were right.
- **The Agent choosing what the judge reads, rejected.** An Agent that leaves out a contrary item would never be caught.
- **A judge as the first key, rejected; as the second, accepted.** A model alone deciding what an Agent may do would be neither bounded nor provable. Behind fixed keys, proved by a blind sample, and recorded, a model is as provable as a `decide` Check is.
- **A judge that reads outside text, rejected.** It would carry injected instructions into the one step meant to catch them.
- **The Agent judging itself, rejected.** Its errors and the judge's would not be independent; the judge must run on another model or adapter.
- **A judge that may also approve what the rules drafted, rejected.** A `draft` rule is a person's choice that a person looks first; nothing below it clears it.
- **Keep the line "Agents read, people write", rejected.** It leaves the product a filing cabinet for decisions made elsewhere, and the work moves to tools that keep no proof.
- **Record an Agent's act as its Sponsor's or confirmer's, rejected.** It would be a false record. The assistant is attributed to the person because the person asked in that turn; an Agent acts on its own schedule.
- **One key: the permission rule alone, not taken.** The Process author, who answers for the rules a Case runs under, must name what an Agent may do there; two keys held by different people catch drift in either.
- **Keep verbatim prompts in Runs, rejected.** They store outsiders' text in the record; references and hashes rebuild what was read without it.
- **Let `rules` mode approve a judgement by rule alone, rejected.** A judgement then lands on a match against fixed fields with nothing reviewing the reason; `auto` with its judge is the one way a judgement acts by itself.

## Consequences

- Agents may approve. The record must carry its proof from the first migration, the Audit package grows, and Evidence bytes in the package become a gate for any Agent judgement.
- Every Agent act in `auto` costs a second model call and its time; a judge that cannot answer in time leaves a Draft, never an act.
- Proving takes Cases. An Agent and its judge each need their blind sample before any judgement acts by itself, so a Process with few Cases of a kind stays at Drafts for longer.
- An Organization where one person holds the authority to change its rules stays at Drafts. Small Organizations with one administrator, and those with few Cases of a kind, get Drafts and measures but not auto: they cannot meet the floor or the bound.
- Injection is the sharpest risk, and the controls keep most outside material in people's hands, so auto reaches less than its name suggests until those controls can be safely loosened.
- An auditor may refuse an Agent's approval. Nothing acts on a judgement until the permission rule names the auditors who accepted it.
- The judge narrows what the keys allow and never adds to it, so the most an Agent can do is still set by rules people wrote, and the record says who wrote each.
