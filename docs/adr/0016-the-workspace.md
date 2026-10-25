# ADR 0016: The workspace: references pinned to versions, replayable questions, working text

## Context

The question is what writing, linking, finding, and structuring become inside a Case that people and Agents share under the rules of [ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md) and [ADR 0017](0017-agents-decide-under-two-keys-and-a-judge.md).

ADR 0013 names three layers that make the product: the record, the rules, and the workspace, where people and Agents think, write, find, and link. The workspace had little: a Comment, a Policy version pasted whole ([client architecture](../client-architecture.md), Policies), and files edited in other tools ([Documents](../documents.md), the opening paragraph). People thought, met, wrote, and decided elsewhere and came back to press Approve. Yet writing is where decisions get made, and references are what make writing provable.

The owner's direction of 2026-10-15 moved this record from Later to now: the Case is the workspace where its decision is made, not a filing cabinet. The owner refined it on 2026-10-19: the Case is "more like an aggregator of relevant case context than an all in one workspace", all in one "in the sense that it's plugging in from other apps not rebuilding other apps". People already live in Outlook, Teams, Slack, SharePoint, and ServiceNow; OfRecord pulls what bears on a Case from them, and rebuilds none of them. Wave 6 builds sections 1, 2, 4, 5, 7, and 8 with meetings ([ADR 0018](0018-meetings.md)); section 3's filters too, while its stored questions come with the first hosted Agent, whose reads they prove. Its tables are the [data model](../data-model.md)'s, The workspace and meetings, and its screens [client architecture](../client-architecture.md)'s, Pages.

## Decision

### 1. The workspace stays inside a Case, and aggregates the context around it

The workspace brings writing, linking, finding, and structuring into the Case, bound to its Requirements, and pulls in the context that bears on its decision from the apps where that context already lives. It reaches nothing outside a Case, Record, or Policy: no folders, no free-floating notes, no public links, and nothing pulled in that is not linked to a Case.

**Native or connected.** OfRecord builds natively only what no other app can do for the decision:

- the Case and its Requirements, Stages, and Milestones;
- the Decision and its reason;
- working text bound to the decision: pages with pinned references and Freeze (sections 2, 4, and 5);
- the record and the Audit package;
- the assistant over the Case's context ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md)).

Everything else is connected, not rebuilt: meetings and their transcripts (from Teams, or an uploaded file; [ADR 0018](0018-meetings.md)), mail threads (Outlook), chat threads (Teams, Slack), documents (SharePoint, OneDrive, Google Drive, Box), signed agreements (DocuSign), and requests (ServiceNow). OfRecord holds no mail client, chat tool, meeting scheduler, or editor for files.

**One context item.** Whatever is connected reaches the Case as a context item of one shape: the app it came from and its kind, the app's own stable id and a link back, its author (an Actor, or a person outside known by name and address), when it happened, its title and text, the Cases it belongs to, who may see it, whether it was written outside the Organization, how it was linked (by a person, by a rule, or suggested and confirmed), and where it came from. A Meeting and an Evidence item from a document source are context items by mapping, not by copy: their own rows stay the truth, and one read relation presents them in the same shape as a mail or chat thread, so the assistant, references, the case query, the case brief, and later Agents read one thing. Connectors and their rules are [ADR 0014](0014-integrations-and-the-extension-platform.md)'s, section 7; the tables are the [data model](../data-model.md)'s, Context.

**Context is soft data.** Linking or unlinking a context item changes no Case and takes no Case lock. It reaches the record only as every workspace material does: cited in a reason, frozen into a page, or added as Evidence, each by a person ([ADR 0003](0003-two-class-write-model.md), section 2).

**The test for a new feature.** Does it pull in or surface context that drives a better, provable decision, or does it rebuild another app? Only the first belongs.

### 2. References pinned to versions, and Cited by

A reason, a Comment, or a page cites a Policy version span, an Evidence Version span, a Decision, a Requirement, a transcript segment, or a block of a frozen page by its id and version. An assistant's answer cites the same way, whole rows by their target (an Evidence item, a Comment, and a history entry among them) with the hash of the text it read, and where each stands now (gone, replaced, decided again, edited since) is read by the same reader that resolves a page's references. The citation is an id, never matched text, as every citation is ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 8, which names the other things a citation may point to). The link stays pinned to the version cited. A quoted passage must equal the cited span, and code checks it. A reference is written in the same transaction as the text that holds it, and a picker offers only what the writer may read.

Every citation opens in one place, whichever surface draws it (Ask, the brief, a page, a reason, a Comment, or a search hit): the server works out where as it resolves the target under the reader's session (`landingHref`, `packages/schemas/src/citation-landing.ts`) and sends the link with it, as Linear keeps `href` on its mention node. A Policy version opens its version's page, a Record its record, a transcript segment its meeting at that moment, a Comment or a history entry the case's History, a Decision or a Requirement the requirement, an Evidence item its document, a context item the Context tab, and a block of a frozen page its page. The link is the reader's, never kept in the stored text, so a target moved or no longer readable never leaves a stale link; a citation in a reason or a Comment, which holds only its id, is asked of the server when followed.

The cited item lists everything that cites it ("Cited by"), with the citing sentence, counted over what the reader may read. A reader who cannot read a citation's target sees that the source is unavailable, never its text.

A name in text that could be a reference and is not (a Policy, an Evidence Version, a Party, a Case) is offered as an unlinked mention, matched exactly but for case, and linked only when the writer chooses it, as Obsidian offers unlinked mentions. Frozen text never changes, so a rename does not rewrite citations: a citation shows the target's current name beside the one it pinned.

### 3. Questions that replay

Cases can be filtered by Attribute value. Every question asked toward a Decision is stored with its filter, its instant, and the rows it returned, so it can be asked again as of then ([ADR 0001](0001-dual-sources-of-truth.md), section 5).

### 4. Working text

Memoranda, determinations, analyses, and minutes are authored pages, kept as Documents with every revision, not as Forms with rich-text fields; Forms keep intake answers.

- **Written on the server, revision by revision.** Each save is an append-only revision that names the revision it was based on, carries the hash of its text and of the revision before it, so the chain cannot be rewritten unseen, and keeps its author spans: who wrote which part, a person, the assistant, or an Agent, stored and never worked out from the text, as a Draft's provenance is. An `assistant` span is text a model wrote for the Member, in OfRecord's assistant or through an MCP or REST client, and the revision's Draft names which; a sent suggestion or model's Draft keeps its drafter's spans and its owner's amendments apart within the one save ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 6). Restoring an earlier revision makes a new one.
- **One writer at a time, with suggestions.** A page has one writer at a time, shown to everyone else ("Rowan Reviewer is editing"); anyone else who may write on the Case suggests, and a suggestion is a Draft the writer sends or discards. Several writers at once come next, on the same editing buffer.
- **Soft data until frozen** ([ADR 0003](0003-two-class-write-model.md), section 2), so it needs no Case lock, and it never becomes a Decision by itself.
- **An editing buffer, not a second truth.** In the desktop app a page and a person's notes are edited in a CRDT (a data type that merges concurrent edits by itself; Yjs, which Linear and Granola use), and its updates go to the server into an append-only store under row-level security, authorized as they arrive. The server's revision is what the record knows; the buffer never arbitrates.
- **The assistant writes by section.** It changes a page only by operations on a named section (insert after, replace), each a suggestion Draft, as Slack's canvases take section edits.

### 5. A frozen page becomes Evidence

Freezing a page makes a Version only when every reference in it resolves and every quotation equals what it cites (section 2). Freeze is decided by the server and is never optimistic: the client sends the revision it shows and its hash, and the server rebuilds the text from its own revisions, checks the hash and every reference, and writes the Version, whose source is OfRecord itself and which names the revision chain by its hash. The Version is then Evidence like any other, added to a Requirement by `add-evidence`, a command. Offline, a page can be marked ready to freeze, never frozen. The revisions before Freeze stay readable by those who may write on the Case and never print in an Audit package; the chain's hash proves how the text was reached.

### 6. Files and resources for outside agents

A Case's material, its pages, Meetings, and transcripts among it, is exposed to outside agents as MCP resources and read tools, under the same row rules, each read recorded. An outside client may only suggest to a page. Later, the material may be a folder an agent pulls. Every change an agent makes comes back as Drafts ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 4). Files never become the record's source of truth, nothing merges silently, and an embed never shows a later version than the one cited.

### 7. Outlines

A page of a known kind (minutes, a determination, a memorandum) starts from an Outline: a skeleton of sections, each a heading and an instruction to the writer and the assistant, saved with the Process version and verified on save ([ADR 0002](0002-pure-engine-verification-on-save.md), section 8). An Outline may fill a facts block from the Case at an instant. A section with nothing to draw on reads "Nothing recorded", never a filler sentence. "Template" already names a starter Process, hence the word Outline.

### 8. Local-first on the desktop, for soft data only

The desktop app ([ADR 0018](0018-meetings.md), section 10) keeps a local copy so that notes typed in a meeting save at once, a meeting is never lost to a bad connection, and a person can read their Cases on a plane.

- **Only soft data is local-first**: a person's notes, a meeting's capture and its transcript buffer, page edits, and the text of a Comment not yet sent. A command is never queued offline ([ADR 0003](0003-two-class-write-model.md), section 4), and a Comment is sent only online, as in the browser.
- **The server is the arbiter.** Edits made offline go to the server when the connection returns, authorized then. A page edit made while another person took the writer's place arrives as a suggestion, never over their text.
- **Encrypted at rest on the device**, its key in the system's key store and leased from the server, so the copy locks itself when the lease runs out; removing the device or signing out wipes it.
- **Read-only offline Cases.** A person may make a Case available offline, a read-only copy.
- **Holds and retention reach the device**, on the existing change feed ([ADR 0011](0011-events-are-the-replication-log.md)), not a second protocol: a hold stops local purging of anything not yet sent, a retention purge is carried out on the device and acknowledged, and the device shows what it has not yet sent.
- **No end-to-end encryption.** The engine, the assistant, Agents, search, legal holds, and records requests must read the content, and a lost password would destroy a record. The server's encryption in transit and at rest holds, with the agency's own keys in a boundary, and the product says plainly what the server can read.
- **The browser keeps today's model**: it reads from memory offline and refuses writes with a reason at the field.

## Alternatives considered

- **An all-in-one workspace that rebuilds mail, chat, and meetings, rejected (owner, 2026-10-19).** People keep living in Outlook, Teams, and Slack, and a second inbox or chat competes where those are better and adds nothing to the decision. Linear pulls Slack threads, pull requests, and tickets onto an issue as attachments rather than hosting the conversation; OfRecord does the same for a Case.
- **A copy of each Meeting and Evidence item in a context table, rejected.** Two stores of the same title and time drift; the read relation maps the existing rows instead.
- **Memoranda as Forms with rich-text fields, rejected** in favour of Documents with kept revisions, which reuse Versions, hashing, staleness, and the Audit package.
- **Obsidian's model, files on the device as the truth, rejected for the record.** A file edited outside the app has no author and no history, and names that resolve by text break a citation pinned to a version. Its instant local editing, merges that never lose text, selective sync, and candour about what the server sees are taken.
- **Several writers at once from the start, deferred.** One writer plus suggestions settles who wrote what without a merge in the record, and the buffer that several writers need is in place for the next wave.
- **Rewriting citations on rename, rejected.** Frozen text never changes.

## Consequences

- The workspace needs no model of OfRecord's, so a boundary install, which may have none, keeps pages, references, Cited by, Freeze, and Outlines ([ADR 0005](0005-agency-boundary-delivery.md), section 7).
- The product does not try to out-build editors; it competes where a page is bound to a Requirement ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), Consequences).
- One writer at a time will disappoint people used to shared editors on long memoranda; suggestions carry them until several writers come.
- The desktop app's local copies are a breach and spoliation surface, held by encryption, a short lease, wipe, and holds enforced on sync.
