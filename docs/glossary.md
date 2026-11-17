# Glossary

The nouns the product uses. UI strings, API fields, MCP tool names, and code identifiers users can see draw from this list.

## Data

| Term | Definition |
|---|---|
| **Organization** | The tenant and isolation boundary. A legal entity. Organizations form a tree. |
| **Project** | A container inside an Organization and the authorization boundary. Holds Processes, Cases, Records, and membership. |
| **Object** | A user-defined type, such as "Purchase Request". Defined at Organization or Project level. |
| **Party** | The one built-in Object: a person or organization, internal or external. |
| **Record** | One instance of an Object. |
| **Attribute** | A typed field on an Object or a Process. Properties: required, unique, multi-value, default, archived. |
| **Attribute value** | One value of one Attribute, with the interval it was active and the Actor who set it. Values are never overwritten; a new value closes the old one. |
| **Actor** | Whoever did something: a Member, External Participant, Agent, Automation, API token, an App Actor (2), the Check Actor (A), or the System. Every write names one. |
| **Member** | A licensed user of an Organization, signed in through its identity provider. |
| **External Participant** | An Actor who is not a Member: a person at a Party, invited by email, who acts by link on what a Case asks of them and never signs in; Shares widen that later. Not a licensed seat. |
| **Contact** | What the product calls an External Participant to the people at their Party: "added you as a contact for Ferncliff Housing Alliance." |
| **System Actor** | The one Actor per Organization that acts in the Organization's own right: it records re-evaluations and deadline events, sends notices, runs an External Participant's commands, and does what a watch or a job decides. Never a person, and never decides a review or approval; an Agent, a separate Actor, may, under the rules of its row (Automation). The product says "the System". |
| **Role** | A named set of permissions granted to a Member, Organization-wide or per Project. |
| **Document** | A work product with a continuing identity across edits and formats: a memorandum, a budget, an agreement. Has a document type. |
| **Version** | An immutable snapshot of a Document's content: one File, numbered per Document, with the source it came from. |
| **Rendition** | A derived representation of one Version, such as extracted text. Never authoritative. |
| **Document type** | An Organization-level catalogue entry that Requirements name: slug, name, accepted content types. |
| **Source** | Where a Version's bytes came from: an upload, an item and version in SharePoint, OneDrive, Google Drive, or Box, or OfRecord itself, for a frozen Page or a Meeting's transcript or notes a person added (wave 6). |
| **File** | One set of bytes in object storage, referenced by hash. |
| **Comment** | A threaded remark on a Case or Record. A thread is resolved, and reopened, on its first comment ("Resolve thread", "Reopen thread"); a resolved thread folds to one line. |
| **View** | A saved filter, sort, grouping, and column set over Cases or Records. |
| **Favorite** | A View a reader keeps in the sidebar's Favorites, theirs alone, filed in a folder or at the top (`favorite-view`, `unfavorite-view`, `file-favorite-view`, `rename-favorite-folder`, `list-favorite-views`; the table `view_favorites`). |
| **Webhook** | A subscription that delivers events to an external URL, owned by a Member or an App Actor and delivering only what its owner can read: signed with its own secret to Standard Webhooks, thin (the event's id and type, never content), retried for about three days and then turned off with its owner told, and kept in a delivery log its owner reads and sends again from (2; [ADR 0014](adr/0014-integrations-and-the-extension-platform.md)). A **delivery** is one message to it, whose id every try and every redelivery sends. |

## Process

| Term | Definition |
|---|---|
| **Process** | A versioned definition of what a Case must satisfy: its Requirements, Stages, Milestones, and impact policy, with the Cases running under it. |
| **Process version** | One saved, verified snapshot of a definition. A Case always knows which version it runs under. |
| **Template** | A Process with its Forms, Policies, Roles, and document types, which one action installs. |
| **Case** | One matter moving toward a defensible outcome: a Record with its facts, Evidence, Requirements, Decisions, and Conditions. |
| **Requirement** | An obligation the Case must satisfy: a review, approval, submission, or acknowledgement. Applies by facts, depends on other Requirements, and is satisfied by Decisions under its rule. Distinct from who is asked to do it. On screen it is a **step** (owner, 23 October 2026): "a process's steps", "A step changed"; "requirement" stays the noun of code, the API, and the model sections of these docs. |
| **Case Requirement** | One Requirement as it stands on one Case, with its status. |
| **Enforcement** | How firmly a Requirement binds: mandatory, standard, or strict. |
| **Stage** | A named group of Requirements that answers "where is this case". Active from its entry Milestone to its completing Milestone; the entry Milestone is a dependency of every Requirement in it. |
| **Rule table** | Shared logic: facts in, a result out, one rule per row with a reason. Used for applicability and for choosing an office. |
| **Test** | A condition on one fact: equals, compares, or lies in a range. |
| **Otherwise** | A rule table's result when no rule matches. |
| **Satisfaction rule** | How many Decisions, from whom, satisfy a Requirement: any eligible Actor, all designated, at least N, or one per office. |
| **Assignment policy** | Who may work toward a Requirement: a Role, designated Members, offices, the Party named by an Attribute, a rule table's result, an Agent on any Requirement, acting by itself only as its Envelope and the permission rules allow (3; [ADR 0017](adr/0017-agents-decide-under-two-keys-and-a-judge.md)), or an Automation or App for non-judgement Requirements. |
| **Office** | A Party of kind organization that a Requirement can be assigned to and that a Member can decide for. |
| **Discretionary Requirement** | A Requirement defined in the Process but not in a Case's initial set, added by command when needed. |
| **Dependency** | A Requirement (satisfied or waived) or Milestone (reached) that must hold before another Requirement may be discharged. |
| **Outcome** | A named result of a Decision with an explicit effect: satisfies, returns, rejects, vetoes, or satisfies with a Condition. |
| **Return** | An Outcome that reopens named Requirements and supersedes their Decisions. |
| **Veto** | An Outcome that blocks every Milestone requiring the Requirement, however many others approved, until overridden or reopened. |
| **Condition** | Two Requirements created by a Decision: an owner's submission and a verifier's acknowledgement, blocking a Milestone or final closure. |
| **Milestone** | An outcome the Case is entitled to once a set of Requirements is satisfied, waived, or not applicable and no blocking Condition is open. A final Milestone ends the Case as approved or closed. |
| **Assignment** | A Requirement waiting on an Actor, with a deadline. The user's to-do item. |
| **Snooze** | A Member's own choice to hide a row of their Inbox until a time. It comes back to the top then, or sooner when a newer notice arrives. Nobody else sees it, and it changes nothing about the Case. My work has no snooze: what waits on a person stays in view. |
| **Escalation** | An additional Assignment made when a Requirement stays overdue; never a state change. |
| **No one can act** | An open Requirement that no one is able to act on: no one holds what its assignment asks, or no one who does may read the Case. "No one can act" is the state's noun on screen (a list's group, a View, a filter, the status chip); `no_one_able` is its notice's kind; "No one is currently able to act on Site visit." is its sentence, on the Case page and in the notice and inbox line; and `no_one_able` is its name in storage and events too (the columns `no_one_able_since` and `no_one_able_cause`, the event `case.requirement_no_one_able`), with a preview's sentences about it in `Difference.noOneAble`. |
| **Working calendar** | An Organization's time zone, working days of the week, holiday set (US federal, US federal with Inauguration Day for the DC area, or none), and its own closed days, which deadlines in business days and from a fact count in. Set when the Organization is made, from its creator's time zone, Monday to Friday, and the zone's country's holidays. |
| **Reminder** | A notice that an open Assignment is still waiting, sent on a schedule of three numbers (first after, then every, a warning before the deadline) and a cap. Recorded as a case event. A person may also remind, whoever started the Case or someone who manages assignments, once a day for each Requirement, a command recorded on the Case that names a pool by its Role; it is apart from the schedule and its cap (wave 7, DECISIONS.md). Never decides. |
| **Business day** | A day the working calendar works. "Due within 3 business days" falls due at the midnight that ends the third. |
| **Decision** | An immutable, attributable judgement: this Actor, exercising this authority, chose this Outcome about this Evidence under these Policy versions, with this rationale, at this time. The product says "reason" to people; the API field is `rationale`. |
| **Authority** | Why an Actor may act. Each kind is in [Case model](case-model.md), Authority. |
| **Delegation** | Authority to decide on behalf of another Actor for a scope and period. |
| **Reopen** | A command that returns a satisfied, waived, or vetoed Requirement to open and supersedes its Decisions, or returns an ended Case to active. Either takes a reason. |
| **Reconfirmation** | A currently eligible Actor affirming that an earlier Decision still holds against changed Evidence or facts. |
| **Withdrawn** | A Requirement that stopped applying, or was removed by command or migration. Nothing about it failed. |
| **Impact policy** | What superseded Evidence, a fact change, or a reopened dependency does to prior Decisions: reconfirm or keep. |
| **Waiver** | A Requirement excused by authority rather than met by a Decision, with a reason. The obligation stands in the record as excused, not satisfied. |
| **Override** | Setting aside a veto by authority, with a reason. An Override does not excuse an obligation; a Waiver does. |
| **Form** | A versioned schema for structured input. |
| **Form response** | One submission of a Form version. |
| **Evidence** | Anything a Decision may cite, bound to a Case and optionally to a Requirement: a Document Version, a Form response, or an external reference. A newer item supersedes an earlier one; both stay. |
| **Fact** | An Attribute value on the Record or Case that applicability or assignment depends on. |
| **Policy** | A versioned governing text: a regulation section, directive, or internal clause. Not directly enforceable: a Requirement that cites it states what a Case must do to show it. A Case never fails a Policy; it fails a Requirement. |
| **Policy version** | One immutable text of a Policy, with the dates it was in force. |
| **Case history** | Every command applied to a Case, in order, with its Actor, authority, and consequences. |
| **Preview** | The consequences of a command before it runs: what it introduces, invalidates, or leaves valid. |
| **Migration** | Applying a newer Process version's differences to an in-flight Case, by explicit command. |
| **Verification report** | Plain-language findings produced when a Process version is checked or saved. |
| **Audit package** | A generated bundle for one or more Cases: every Decision, Evidence item, Attribute change, Actor, and Policy version, as PDF and JSON/CSV, with a certificate of who was asked, opened, and decided. |
| **Certificate** | The Audit package's section that lists, per person asked or deciding, their name, email, role, how they were identified, the channel, and when they were asked, first opened what was asked, and decided, as DocuSign's certificate of completion does. |
| **Identification method** | How the person who recorded a Decision was identified: signed in through the Organization's identity provider, an emailed single-use link (with or without their own sign-in), an External Participant's link, Teams or Slack with a connected account, Teams with a same-tenant account, an API token, a Check, or the System. Recorded on every Decision. |
| **Opened** | The first time a person acted on what an Assignment asks (opened it in the app, or posted from its emailed page), or opened an Evidence Version, recorded once per person and object. Showing an emailed page is not an open, since a mail scanner fetches it too. |

## Tenancy

| Term | Definition |
|---|---|
| **Ownership edge** | A parent and child link between Organizations in one legal family. The parent sees the child per explicit Role grant. |
| **Monitoring edge** | A link between different legal entities. The monitoring Organization sees only what has been shared. |
| **Share** | A scoped grant of access to one Case for another Organization or an External Participant. |
| **Roll-up** | A parent's aggregate over its children. Complete over ownership edges; shared data only over monitoring edges. |
| **Deployment** | One installed instance: multi-tenant SaaS, or one Organization tree inside a customer's cloud boundary. |

## Automation

| Term | Definition |
|---|---|
| **Automation** | A deterministic rule: Trigger, Conditions, Actions. Acts as an Actor. |
| **Agent** | An AI Actor that OfRecord runs, with a goal, a bounded tool set, Policies it must cite, a budget, a Sponsor, and a version (3). It drafts for a person to confirm, and acts by itself only where its Envelope and a permission rule both allow it and, in auto mode, the judge approves, recording all three, its version, and what it read. It never bypasses separation of duties. Its acts are never shown as a person's ([ADR 0017](adr/0017-agents-decide-under-two-keys-and-a-judge.md)). |
| **Sponsor** | The Member who answers for an Agent (3). An Agent may do only what its tools and its Sponsor's current grants both allow, and is suspended when its Sponsor loses that authority. |
| **Envelope** | The part of a Process version, written by its author and verified on save, that names what an Agent may do by itself on which Requirements, and when (3). One of the two keys an Agent's own act needs. |
| **Permission rule** | A rule that lets an act happen, makes it a Draft, or denies it, set by the Organization, a Project, or a person, each lower layer only tightening ([ADR 0013](adr/0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 9). The other key an Agent's own act needs (3), and only an Organization rule, saved by one person who may change the Organization's rules and confirmed by another, lets an Agent act on a review or approval (2). |
| **Mode** | How permission rules apply to a channel or an Agent, from reading only, through drafting everything, to acting by itself inside its Envelope under a permission rule, and, in auto, past the judge as well (2; the Agent modes 3). A lower layer may only lower it. |
| **Judge** | In an Agent's auto mode, a second model, never the Agent's own, that reviews each act the permission rules and the Envelope leave open, after them (3). It may only stop an act, never allow one the rules refused; it always reviews a review or approval, never reads text from outside the Organization, approves only at or above its threshold with a confidence its model reports, and is proved by a blind sample as a Check that decides is. Its verdict is kept on the act ([ADR 0017](adr/0017-agents-decide-under-two-keys-and-a-judge.md), section 4). |
| **Assistant** | The AI helper in OfRecord that a Member asks for help (3). It acts as that Member through the same operations an MCP client calls, and is not an Actor: what it does is the Member's act on channel `assistant`. What is sensitive it drafts. Distinct from an Agent, which acts under its own identity ([ADR 0013](adr/0013-assistant-and-outside-clients-draft-what-is-sensitive.md)). |
| **Draft** | An act the assistant, an MCP client, a REST OAuth client, or an Agent prepared: an operation and its input, held until a person sends it from OfRecord or discards it. The assistant's and a client's Draft is for the one person it acts for (2); an Agent's is for the people the Requirement asks, any one of whom may confirm it (3). Nothing on the record changes until it is sent. It keeps the model's input apart from the person's edits, goes stale when its Case changes, and is never erased (2). Not a Form's, a Process's, or a Policy's unsaved draft in an editor, which is kept for its writer as unsent words are, and not what `draft-process` answers, which is saved by its own operations. |
| **Review gate** | A review or approval Requirement where an Agent drafts and a person decides, because its Envelope or the permission rules do not let it act by itself (3). |
| **Run** | One execution of an Automation or Agent on one Case, from waking to pausing. An Agent's Run names the Agent's version and counts against its budget, and every act it makes carries the Run. |
| **Knowledge base** | Policies and Organization documents, indexed for cited answers. |
| **Case mailbox** | A system-owned email address bound to a Case. Mail it receives reaches the Case as Context items, through the Outlook Connector or the profile's inbound mail. |

## Reporting

| Term | Definition |
|---|---|
| **Report** | A saved definition: metrics, dimensions, filters, `as_of`. |
| **Report template** | A versioned schema plus a mapping from Case data to fields, with the Policy it satisfies. |
| **Filing** | A produced report sent up an edge. Itself a Case. |
| **Schedule** | When a Report or Filing is produced and to whom. |
| **Export** | A CSV, XLSX, or PDF of a Report, stamped with `as_of`, Actor, filters, and version. Also the audit log as CSV, and the whole Organization as one ZIP of its Projects' Audit packages and its own records, each built in the background, downloaded by whoever asked for it for 7 days, and recorded (wave 7). |
| **`as_of`** | A timestamp parameter on every read of history. Results reflect what was true then. Default now. |
| **Insight** | A reading of the rows a list's filter keeps: a measure (what is counted or timed), a slice (the groups), and a segment (each group's parts), shown as a graph, a table, or one number, with the rows behind each mark (wave 6). |
| **Query run** | A stored Insight answer that left the screen: the query, its instant, who read it under what access, the rows it counted, and the numbers, each hashed so it can be replayed (wave 6). |
| **Watch** | A Project's audit watch (2): the System reads the FAC for the subrecipients the Project has Cases about, sets the facts it reports, and may start each one's next Audit year Case ([Public records plan](public-records-plan.md)). |

## Access

| Term | Definition |
|---|---|
| **Channel** | How an Actor acted: web, email, API, an import, a connected MCP client (`mcp:<slug>`), the assistant (3), a Check (A), the System's own (2), the FAC, for a Fact the System set from it (2), an App (`app:<slug>`), Teams, or Slack (2); an Agent, on its own channel (3, ADR 0017). Recorded on every Decision, and on every write that records its Actor. A sent Draft is recorded on the channel it was sent from, with the channel that drafted it. The product says "through the assistant" or the client's name. |
| **Safety tier** | One of four confirmation levels for API and MCP operations: reads, data writes, non-judgement commands, and judgements (Decisions on reviews and approvals, waivers, overrides). |
| **Access code** | A code the asker gives an External Participant another way, never by email, which they enter on their emailed page before it shows a Requirement that asks for one (wave 7). Only its hash is kept; five wrong tries lock it until a new one is set. |
| **Magic link** | A URL bound to one Actor and one Assignment that records one decision or submission and expires; opening it records nothing; only a post from it records an open or a decision. The product says 'link'. |
| **Notification** | A record of one message to one person about one Assignment, comment, decision, or failed job. Every one is listed in their Inbox; email is chosen per kind. The product says "notice". |
| **Inbox** | A Member's feed of notices: what happened that involves them, one row per Case, as Linear's Inbox is beside My issues, and the first page after sign-in. Its state, read or unread, Done, or snoozed, is theirs alone and changes nothing about the Case. My work holds what waits on them; the Inbox, what they were told. The product counts "unread notices" and says "No notices" when there are none. |
| **Done** | Removing a row from the Inbox. A newer notice brings it back. Done changes nothing about the Case: an Assignment stays in My work. |
| **Follow** | To have a Case's decisions and comments reach one's Inbox. A Member follows the Cases they start, are asked on, decide on, comment on, or are mentioned in, unless they unfollow them, and may follow any Case they read. |
| **Daily summary** | One email each morning, at 08:00 where the person is, telling of the mentions, replies, and other notices they chose not to get at once. What asks them to act is never held for it. The API calls it a `digest` notice. |
| **Deployment profile** | Configuration selecting adapters for identity, email, storage, keys, and models, and setting defaults such as the Check ceiling. |

## Integrations

Terms of [ADR 0014](adr/0014-integrations-and-the-extension-platform.md); Phase 2 unless marked.

| Term | Definition |
|---|---|
| **App** | An integration registered with OfRecord under a slug and a name: an integration OfRecord ships, a customer's own system, or later a partner's bundle. A private App, a customer's own system, is approved by the Organization's administrator; OfRecord reviews only Apps listed publicly. Not the web app, which the product calls OfRecord. |
| **Installation** | One App installed in one Organization: the Projects chosen, the Scopes granted and who approved them, its credential (a client secret, or a key it signs its token requests with), and its signing secret. Uninstalling ends its access and cancels what waits on it, visibly. |
| **App Actor** | The one Actor per Installation through which an App acts as itself, named as the App is, on channel `app:<slug>`. Never decides a review or approval; decides a submission or acknowledgement only where a Process names it; otherwise adds Evidence. |
| **Scope** | One registry operation, or a group of them, granted to an Installation, with the purpose the App gives for it, shown at install. A sensitive Scope (tier 2b) is granted only when the administrator ticks it by name. A new version that asks for more waits for an administrator. |
| **Callback** | Where an App's waiting system hears how a Case went: named on `start-case`, signed with the Installation's signing secret, told of the Case's states and once of its end, then forgotten. It belongs to one Case and one Installation and ends when the Case ends, at its expiry, when cancelled, or when the App is uninstalled. Never a URL that works by itself (2). |
| **External reference** | A request's id in the system that sent it, with its source and a link back; a second `start-case` with the same one from the same App answers the Case the first started (2). |
| **Approval card** | The message in Teams or Slack that shows what an Assignment asks, with the emailed page's content and the Outcomes a person may choose there. A copy of the Case, never state of its own: every copy is rewritten once the outcome is recorded. Between a press and the server's answer it reads "Recording your decision…" with no button. Each Outcome it may decide shows its confirmation sentence; Return, Reject, and anything that needs a reason open OfRecord. |
| **Chat identity** | A person's Teams or Slack account, connected once to their Actor through OfRecord's sign-in (from a card's Connect button, or for Slack by Sign in with Slack in settings), or matched by the same Entra tenant the Organization signs in with. The product says "connect" and "disconnect", and names the account as the platform names it ("the Teams account Ada Approver", "the Slack account Ada Approver"). A connected account decides as an emailed link does; a same-tenant one counts as signed in. |
| **Slack workspace** | A Slack workspace, or an Enterprise organization, that an administrator added OfRecord to with Add to Slack, so its members can connect their accounts and get approval cards there. The product says "add" and "remove"; removing it disconnects its members. Not an Installation, which is an App's. |
| **MCP client** | A program outside OfRecord that calls its tools over the Model Context Protocol, such as Claude Code, Codex, or Gemini CLI, acting as the person who connected it, on channel `mcp:<client>`. It drafts what is sensitive and never decides a judgement (ADR 0013). Wave 5. |
| **Allowed client** | An MCP or OAuth client an Organization's administrator allowed, by its client id, to read only or to read and write. No other client can sign anyone in, and revoking one ends every token it holds. The product says "allow" and "revoke". Wave 5. |
| **Connection** | One person's sign-in of one allowed client: the tokens it acts as them with, for one Organization. The product says "connect". Wave 5. |
| **Connected clients** | The settings page that lists a person's own Connections, each with Disconnect, as GitHub lists a person's authorized OAuth apps. Only the page's name; the rows are Connections. Named clients, not apps, since an App is an integration (owner, 2026-10-14). Wave 5. |
| **Toolset** | The MCP tools of one registry group, served at an address of its own (`/mcp/x/<toolset>`), as GitHub's MCP server serves its toolsets. `/mcp` serves the default toolsets (cases, assignments, and inbox, with `whoami`), `/mcp/x/all` every one, and `/readonly` after any address its reads alone. Wave 5; the default set, 2026-10-28. |
| **External reference** | The system and id an outside system gave a request it started as a Case (`external_ref`). A second start with the same reference answers the same Case. |

## Workspace and meetings

Terms of [ADR 0016](adr/0016-the-workspace.md) and [ADR 0018](adr/0018-meetings.md). Wave 6.

| Term | Definition |
|---|---|
| **Page** | Working text on a Case: a memorandum, a determination, an analysis, or minutes. Rich text with headings, tables, and blocks, kept as append-only revisions, each with who wrote which part (a person, the assistant, or an Agent). One writer at a time; anyone else who may write on the Case suggests, as a Draft. Soft until frozen. Not a screen: the emailed page, the Draft's page, and the case page are places in the product, named by what they show. |
| **Revision** | One saved state of a Page, numbered, naming the revision it was based on and the hash of the one before it, so the chain cannot be rewritten unseen. Restoring an earlier one makes a new revision. |
| **Freeze** | Turning a Page into a Version, which the server does only when every Reference in it resolves and every quotation equals what it cites. The Version's source is OfRecord itself, and it is then Evidence like any other once it is added to a Requirement. "Freeze" is the button; "frozen" the state. |
| **Outline** | A Page's skeleton for one kind (minutes, a determination, a memorandum), saved with the Process version: each section a heading and an instruction. A section with nothing to draw on reads "Nothing recorded". Named so because a Template is a starter Process. |
| **Reference** | A link from a reason, a Comment, or a Page to what it cites, by id and version: a Policy version span, an Evidence Version span, a Decision, a Requirement, a transcript Segment, or a block of a frozen Page. Never matched text. Not an External reference, which is another system's id for a request. |
| **Cited by** | The list, on a Policy version, an Evidence Version, a Decision, or a Segment, of everything that cites it, each with its citing sentence, counted over what the reader may read. |
| **Meeting** | A meeting about a Case (later, several), with its time, attendees, transcript source, capture state, and consent events. A Context item, its transcript from Microsoft Teams or an uploaded file. Read by the members who can read every Case it is about. Soft data: it changes no Case until a person adds something from it. |
| **Capture** | OfRecord transcribing a Meeting itself, from the person's own computer, with no bot in the call. Built and paused: off by default until a pilot shows demand ([ADR 0018](adr/0018-meetings.md), section 13). Starts only once the server recorded the consent gate's answer; pauses and stops at one press; shows an indicator that cannot be hidden. |
| **Transcript** | A Meeting's machine text, as Segments, from one source: OfRecord's capture, a meeting platform such as Microsoft Teams, or a file a person uploaded. Labelled as machine text, and read by the attendees who are members who can read the Case. Added to a Case as Evidence only by a person; otherwise deleted on schedule after the minutes are sent, unless a Legal hold covers it. |
| **Segment** | One stretch of a Transcript: its text, start, end, speaker, and Speaker source. Cited by id. |
| **Speaker source** | How a Segment's speaker is known: by the channel (the capturing person's microphone is "you", the rest "others"), by the meeting platform's identity, or as confirmed by a named person. A name the assistant proposes is "not confirmed" until confirmed. Never by voiceprint. |
| **Your notes** | One person's notepad for one Meeting, typed during it. Private to the writer, not to an administrator; the assistant reads them only in the writer's own turn. They reach the record only when the writer adds them. |
| **Case brief** | What the assistant drafts for one person from all of a Case's context: what each open Requirement needs and what is missing, what conflicts, and what was said or decided and where, every line citing what it rests on ("Why is this here"), "Nothing recorded" where a section is empty. A Draft of a page for that person, marked stale once anything it read changes; sent, it is a page. Made on request, and without asking once a Meeting's transcript arrives. |
| **Enhanced notes** | The assistant's version of a person's notes, the Transcript, and the Case's context, beside Your notes and never in their place: a Draft for that person, made after the Meeting, every line citing the Segments it rests on ("Why is this here"), the person's own lines kept as theirs. Labelled "Drafted by the assistant" until sent. |
| **Follow-up** | An action a Meeting or a chat proposes, as a Draft of a real operation: ask for a document, add a Discretionary Requirement, set a fact, return with asks, or mention someone in a Comment. Sent, it is that operation. Never a task of its own. |
| **Retention class** | What kind of material something is, for how long it is kept: minutes and added transcripts follow their Case; an unadded transcript is intermediary and goes once the minutes are sent; Your notes are the writer's until added. Each class cites a records schedule on the Process version. |
| **Legal hold** | An order, placed by a Records officer, that stops every way material it covers could be deleted, on the server and on the desktop app, until it is released. Scoped by Case, Meeting, Custodian, and date range. A pending records request holds material the same way. |
| **Custodian** | A person whose material a Legal hold covers. Their unadded notes stop being deletable, and no one reads them until a Records officer exports them under the hold, which the audit log records. |
| **Records officer** | A member who may place and release Legal holds and export what a hold covers. Every such act is audited. |
| **Context item** | Something from an app people already use that bears on a Case and is linked to it: a meeting, a mail thread, a chat thread, a document, or a request. Has the app it came from, the app's own id and a link back, its author, its time, its title and text, the Cases it belongs to, who may see it, and whether it was written outside the Organization. A Meeting, and Evidence from a document source, are context items too, read in the same shape from their own rows. Soft data: it reaches the record only when a person cites it, freezes a Page that cites it, or adds it as Evidence ([ADR 0016](adr/0016-the-workspace.md), section 1). The case page's Context tab lists them. |
| **Lead** | Something a search found in an app people already use, such as a mail, a Teams message, a file, or an event, searched as the person so the app's own permissions decide what they see. Carries its app, a link, its author, its time, and an excerpt. Kept nowhere and read by no brief, Decision, or judge until a person attaches it, when it becomes a context item, read again as them ([ADR 0014](adr/0014-integrations-and-the-extension-platform.md), section 7). Never Evidence by itself. |
| **Context link** | One Context item's tie to one Case, and how it was made: by a person, by a rule the Organization set, or as a suggestion a person links or dismisses. A dismissed suggestion is not suggested again. Unlinking keeps the tie's record. |
| **Connector** | The part of OfRecord that reads Context items from one app, such as Outlook, Microsoft Teams, Slack, SharePoint, Google Drive, Box, or ServiceNow: it recognizes a link a person pastes and reads the item behind it again to refresh it. It only reads, and acts as no one; the Deployment profile lists the Connectors a deployment has ([ADR 0014](adr/0014-integrations-and-the-extension-platform.md), section 7). Not an App, which acts in OfRecord as its own Actor. |

## Checks

Terms of the assisted submission slice (A), specified in [Assisted submission](assisted-submission.md). A definition above marked (A) names a value the slice adds; it is not in Phase 1.

| Term | Definition |
|---|---|
| **Check** | A typed question a Process author attaches to a Form, a document type, or a Requirement, which a model answers about what is submitted. Versioned with its Process version. |
| **Check run** | One stored answer to one Check over one set of inputs: the question, the inputs by reference and hash, the answer, its confidence, the model, and the setting and threshold in force. Distinct from a Run, which is an Automation's or Agent's. |
| **Check result** | What a Check run came to: no concern, a concern, not sure, or could not run. |
| **Check setting** | How much a Check may do: advise, require, or decide. Set per Check by the Process author. |
| **Check ceiling** | The highest Check setting a Deployment or an Organization allows: off, advise, require, or decide. |
| **Threshold** | The confidence at or above which a Check's answer counts. |
| **Held** | A submission a Check set to require stops until the concern is fixed or a person submits with a reason. |
| **Check override** | A person's recorded choice to submit past a held Check, with a reason the reviewer sees. Not an Override, which sets aside a veto. |
| **Check Actor** | The one Actor per Organization that records a Decision a Check made. Never decides a review or approval. |
| **Ask** | One specific thing a Return requires of the requester, kept by the reviewer on the Decision. A resubmission is checked against exactly the asks of its Return. |
| **Sample** | The share of items a Check would have satisfied that goes to a person instead, who decides without seeing the Check's result. |
| **Hit** | A Check run a person later agreed with: no concern and accepted, or a concern and returned for it. |
| **Miss** | A Check run that found no concern on a submission a person then returned for that Check. |
| **False alarm** | A Check run that found a concern on a submission a person then accepted. |
| **Accuracy** | Hits as a share of hits, misses, and false alarms, per Check. |
| **Process health** | Figures read from the case history per Process: time per Requirement, where Cases wait, and how often submissions are returned. |

## How the product writes

Every sentence a person reads follows one set of rules, the practice of Linear, GitHub, and Stripe and of the GOV.UK, Apple, and Microsoft style guides. This document capitalizes the terms it defines; the product does not.

- **Common nouns are lowercase in running text**: case, step, stage, milestone, record, object, attribute, evidence, decision, outcome, assignment, process, project, role, policy, form, document, version, view, member, organization, audit package. "This case ended on 27 September 2026 as approved."
- **Names keep the capitals their author gave them**: a Requirement's ("Budget review"), an Outcome's ("Reject"), a Role's ("Approver"), a Process's, a Project's, a Policy's, a person's, an Organization's. A numbered case is a name: "Case 4". A sentence opens with a capital as any sentence does.
- **Names are not quoted**: "Reject on Approval needs a reason." Verification findings name Requirements and Milestones the same way: "Every approved case passes Legal review."
- **Headings, titles, labels, and buttons are sentence case** and end without a full stop: "Decision recorded", "What happens next", "This case has ended". A sentence ends with one.
- **Sentences are short and plain.** No em-dashes, no exclamation marks, and "please" only to soften a request to a stranger ("Not Ada Approver? Please close this page."). Say what is so and what the person can do.
- **One word for one thing.** API field names, operation names, enum values, and error codes are identifiers and keep their spelling; the words people read are these:

| Say | Not | As in |
|---|---|---|
| reason | rationale, why | "Reject on Approval needs a reason." The API field is `rationale`. |
| add (evidence) | attach, bind | "Add file"; "The quote changed after it was added to Budget review." |
| decide (a person), choose (an Outcome), record (what the product does) | record a decision, said of a person | "Sign in to decide"; "You chose Approve on 27 September 2026."; "Decision recorded" |
| sign in | log in | "Sign in to decide" |
| link | magic link | "This link works once, until 3 May 2026." |
| ended, then how: approved, rejected, or closed | finished | "This case ended on 3 May 2026 as closed." `close-case` closes it. |
| ended | not active, cancelled | "Approval ended with the case." A requirement or stage still open when its case ended; satisfied, waived, and complete keep their status. |
| overdue | late, past due | "Budget review is overdue." |
| waiting on (whose turn it is); asked (who may act) | assigned to | "Waiting on Sam Lee."; one decision by any of them settles it, so "Waiting on you or Sam Lee.", and "and" only where each must still decide; "not among the people asked"; `reassign` names the command: "was reassigned to you" |
| assign to me, unassign me (a requirement from its pool) | take, release, claim | "Sam Lee assigned themselves Budget review."; "Assigned to you"; a pool no one is assigned reads "Unassigned", by name and never by role. No claim is offered where the reader is the one person asked. `claim-assignment` names the command. |
| case, or the link that was sent | request | "This link is for Ada Approver." A name may hold the word: the Process "Purchase request". |

## Words that never appear on a user-facing surface

The product's nouns are the ones this glossary defines, and the engine renders every sentence about a Case; the web app words only identifiers and instants, beside the fixed sentences about the reader's own lists and controls that [Client architecture](client-architecture.md), Design system, quotes. Workflow-tool words for a unit of work are not used, but for "step", which is what a person calls a process's part on screen (owner, 23 October 2026; Requirement, above). API fields and schemas keep the model's noun: `banned-field.grit` refuses "step" in a property name in `packages/schemas`, since the versioned API names `requirement_*`.

"Decision table" is also avoided, since a Decision is an act on a Requirement by a person, an Agent, or a fixed rule, never a table's output; say "rule table".

### Internal words

The model's words a person never reads, in a label, a heading, a sentence, a notice, a page, a generated document, or a human-readable sentence of the API (a description, a problem's message, a permission's text) (interaction standard CP-1). The API's identifiers keep the model's words: field names (`requirement_id`, `rationale`), operation names (`add-requirement`), routes (`/requirements`), and the Audit package's CSV column names, so links and files people rely on stay stable (DECISIONS.md). `tools/biome/internal-words.grit` refuses each form in the third column in every string literal and JSX text of the web app, the API's pages, the engine, the service, and the schemas, and the engine's sentences are held to it in `packages/engine/src/writing.test.ts`; `tools/biome-config.test.ts` builds a case from each row and holds the plugin's forms and this column equal, both ways. Where a word is also ordinary English ("a binding decision", "evaluation criteria", "a claim"), only the phrases that are the model's are refused. What is not copy passes: an identifier (an operation's name, a key, a path), a field named in backticks, a placeholder (`{requirement}`), SQL, and an internal error's message.

| Internal word | Say instead | Forms the lint refuses |
|---|---|---|
| requirement | step | requirement, requirements |
| rationale | reason | rationale |
| attach | add | attach, attaches, attached, attaching |
| bind | add | bind evidence, binding evidence, evidence binding |
| log in | sign in | log in |
| magic link | link | magic link |
| past due | overdue | past due |
| pool | the people asked, "Anyone in Approvers" | pool, pools |
| unsent words | what was typed and not sent | unsent words, unsent text |
| evaluation (of a case) | where it stands | case evaluation, its evaluation |
| claim (an assignment) | assign to me | claim assignment, claim it, claim this |
| take, as a label | Assign to me | Take |
| decision table | rule table | decision table |

"Finished" is said "ended" of a case, and "release" is a legal hold's own act, so neither is in the lint: both are also ordinary English ("before it finished"), as "take" is in a sentence ("This may take a minute").
