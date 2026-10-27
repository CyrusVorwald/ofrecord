# ADR 0018: Meetings: one Meeting on a Case, any transcript source, consent before capture

## Context

The owner's direction of 2026-10-15: a Case is the workspace where its decision is made, not a filing cabinet, so Granola's loop is built into the Case rather than imported from Granola. A meeting about a Case is captured in it, the notes are enhanced with the Case's own context, and the follow-ups become Requirements and Drafts in it. The owner added that people should keep their meeting tools (Teams, Google Meet, Zoom and the others) and choose OfRecord's transcript or the platform's.

Until now the specifications ruled meetings out. The [README](../../README.md)'s "not" list named calendar ingestion; [API and MCP surface](../api-surface.md), Excluded, named meeting and call-recording tools; and [ADR 0014](0014-integrations-and-the-extension-platform.md), section 5, let Granola's notes in only as a Document a person chose, "not a meeting or call-recording tool". The meeting-notes study (`~/dev/research/platforms/meeting-notes.md`, owner decided 2026-10-14) gave the legal and records ground this record stands on; its build order, imports first, is superseded by the 2026-10-15 direction.

The owner's refinement of 2026-10-19 narrows the build: OfRecord is an aggregator of a Case's context, not a rebuilder of the apps it comes from ([ADR 0016](0016-the-workspace.md), section 1). People already hold their meetings in Teams, Google Meet, and Zoom, and those platforms transcribe them. So a Meeting is a context item whose transcript comes from its platform or from a file a person uploads; OfRecord's own capture, scheduling with invitations, calendar reading, and the desktop app are paused (section 13), built but off by default, until a pilot shows demand.

Four things are not in question:

- **The record stays exact.** Everything a meeting produces is soft data until a person adds it as Evidence, freezes it into a Version, or cites it in a Decision ([ADR 0016](0016-the-workspace.md), section 4; [ADR 0003](0003-two-class-write-model.md), section 2).
- **Model text reaches a person only labelled**, and enters the record only when a person sends it ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 7).
- **Decisions are never optimistic** ([ADR 0003](0003-two-class-write-model.md), section 3). Nothing in a meeting decides.
- **Egress is the profile's** ([ADR 0006](0006-ports-and-adapters-deployment-profiles.md), section 5): the API process is the only place that calls out, to hosts the profile lists, and a boundary install accepts no inbound path the agency has not authorized ([ADR 0005](0005-agency-boundary-delivery.md), section 4).

Some terms, in plain words:

- **All-party consent** means every person in a conversation must agree before it is recorded. About a dozen US states require it, and the federal Wiretap Act treats live transcription as acquiring a conversation's contents even when no audio is kept, so consent, not discarding audio, is the defence.
- **A meeting bot** is a program that joins a call as a participant to record it. **Botless capture** records from the person's own computer instead, so the platform shows nothing.
- **A legal hold** stops the deletion of material that litigation, an audit, or a records request may need. **A custodian** is a person whose material a hold covers. **Spoliation** is destroying such material.
- **A records schedule** is the published rule, such as the National Archives' General Records Schedules, that says how long a kind of record is kept.

## Decision

Identifiers, settings, thresholds, and sentences are [DECISIONS.md](../../DECISIONS.md)'s, the entry on Values the ADRs rely on, ADR 0018 group; tables are the [data model](../data-model.md)'s, The workspace and meetings; screens are [client architecture](../client-architecture.md)'s, Meetings.

### 0. Paused: OfRecord's own capture, invitations, and calendars (owner, 2026-10-19)

Transcripts come from where people already meet: Microsoft Teams through Graph and an uploaded file now, Zoom and Google Meet next. OfRecord's own capture (sections 3, 6, and 10: the browser, the desktop app, the capture bar and the consent gate), the invitations it sends (section 6, layer 1), and people's calendars (section 9) are paused until a pilot shows demand. Their code and tests stay, behind the profile's `native_meetings` default, off in every profile: while it is off there is no way in from any page, and their operations refuse in plain words ("Capturing a meeting in OfRecord is paused. Link the Teams meeting, or upload its transcript."). Turning it on later must also allow the microphone and a tab's audio (`Permissions-Policy`) on the capture pages alone; every response denies both while paused. The sections below stand as the design that waits; [DECISIONS.md](../../DECISIONS.md), the entry on Transcripts from where people already meet, says why.

### 1. A Meeting belongs to a Case

A Meeting is a meeting about one Case, and one of its context items ([ADR 0016](0016-the-workspace.md), section 1): its row stays the truth, and the Case's context reads it in the shared shape, its platform's meeting id as the external id, with its time, its attendees, its transcript source, its capture state, and its consent events. It is designed to span several Cases, which committee mode (quorum, recusals, and a vote rule in the engine, each needing its own record) brings in the next wave. A Meeting about no Case is not offered: nothing is written outside a Case, Record, or Policy ([ADR 0016](0016-the-workspace.md), section 1).

A Meeting is read by the Members who can read every Case it is about. It is soft data: scheduling, linking, and notes change no Case, need no Case lock, and enter the Case history only through what a person adds or freezes.

### 2. One Meeting, any transcript source

A Meeting's transcript comes from one source, the person's choice: a meeting platform's transcript fetched after the meeting, or a transcript file a person uploads. OfRecord's own capture is a third source, built and paused (section 13). Every source is turned into the same segments, each with its text, its start and end, its speaker, and how the speaker is known (section 5), before anything else reads it, so Enhanced notes, chat, "Why is this here", follow-ups, and the record work the same whatever the source. The record names the source in words: transcribed by OfRecord, from Microsoft Teams, or uploaded by a named person.

- **Platforms in order of the buyers.** Microsoft Teams first, through Microsoft Graph, since it is the one platform source that reaches GCC, GCC High, and DoD; then Google Meet and Zoom; Slack huddles, Webex, and a Granola import when a customer asks. A platform blocked by its tenant's policy is said plainly on the Meeting, never a silent failure.
- **Only its organizer or an invitee links a platform's meeting**, proven by the person's own Microsoft account, its Entra object id, never an email or a name: the organizer, a participant Teams lists, or one Teams answers the meeting for under their own account, which covers a meeting made in the Teams or Outlook client whose attendees Teams does not list. A person with no Microsoft account connected is asked to connect it; anyone else is answered as if there were no meeting at the link, which hides whether one exists, as Teams does (service E-1). A meeting already on the Case answers its link for anyone who reads the Case.
- **Inbound from a platform is verified**, as every call into OfRecord is ([ADR 0014](0014-integrations-and-the-extension-platform.md), section 3). A boundary install accepts no inbound notification it has not authorized, so there it asks the platform outbound, after the meeting, for what it would otherwise be told.
- **A platform's own AI summary**, such as Microsoft 365 Copilot's or Zoom's, is kept apart from the transcript and from OfRecord's notes, labelled with the vendor's name and as not reviewed in OfRecord, and never used as OfRecord's notes. Added as Evidence, it is a Document Version with that label, as [ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 7, labels model text.
- **No meeting bots.** Platforms now hold detected bots in the lobby, bot vendors charge per hour, none shows a federal authorization, and a bot does nothing for a meeting in a room. Botless capture and platform transcripts cover the same ground with no third party in the call.

### 3. The transcription port

Transcription is a port of its own, beside the model port's typed decisions and text completion, and the profile selects its adapter ([ADR 0009](0009-model-gateway.md), section 2, says what each adapter is and which terms bind it).

- **The client talks only to OfRecord.** The browser and the desktop app stream to the API process, never to a speech provider; the API relays to the provider the profile names, under the same egress rule as every model call. On-device transcription sends only final text.
- **Interim text is never stored.** Final segments are written in batches during capture and on stop. A short replay buffer of audio for a dropped connection lives in memory only.
- **No audio is kept by default.** Audio is kept only where a law requires a recording of that meeting, by a jurisdiction preset that committee mode brings, and kept audio is then a Document Version with its own retention class (section 8).
- **A profile with no transcription adapter** still has Meetings, Your notes, uploaded transcripts, and platform transcripts; capture says it is unavailable in this deployment ([ADR 0005](0005-agency-boundary-delivery.md), section 7).

### 4. Three parts, kept apart

A Meeting holds three kinds of text, and none ever overwrites or passes for another.

- **Your notes** are one person's notepad for one Meeting, typed during it. They are private to the writer: not their manager, not an administrator. The assistant reads them only in the writer's own turn. They reach the record only when the writer adds them, as a Document Version the writer authored. Until then they are notes for one's own recollection, which 36 CFR 1222.20(b) says are not federal records. A public-records preset marks them as records from creation and stops their deletion.
- **Enhanced notes** are the assistant's version of a person's notes, the transcript, and the Case's own context: its open Requirements, cited Policy spans, and the Evidence still missing. They sit beside Your notes, never in their place. They are a Draft for that person ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 4), with stored per-passage spans of who wrote what (section 6 there), the person's own lines kept as theirs, and every line citing the transcript segments it rests on by id. When the person sends them they become a page or part of the minutes, and the model's original is kept by hash.
- **The transcript** is machine text from its source, labelled as such, primary over anything written from it.

**Enhanced notes are made after the meeting without asking**, once the meeting has ended and the transcript is long enough to be worth it, for the person who captured or linked the Meeting and for no one else. That person's capture or link is the turn the assistant acts in ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 2). Below the threshold, a button makes them. A profile with no text adapter makes none.

**As built (wave 6, slice E): the case brief.** The owner widened Enhanced notes to the whole Case on 2026-10-19: what the assistant makes after the meeting is the case brief (glossary), drafted from the transcript beside the Case's other context items, its open Requirements, Evidence, and the Policy versions its Decisions cite, with the meeting's lines cited by segment id; minutes are an Outline's draft of the meeting, a page the chair sends and freezes, which records the minutes as sent. The writer's own notes steer their brief alone, their headings becoming its sections ([DECISIONS.md](../../DECISIONS.md), the case brief).

**Follow-ups** the assistant proposes from a meeting are Drafts of real registry operations, each the person's to send or discard: ask for a document, add a Discretionary Requirement, set a fact, return with asks, mention someone in a Comment. There are no free-floating tasks.

### 5. Speaker sources, and no voiceprints

Each segment says how its speaker is known: by the channel (the capturing person's microphone is "you", the rest is "others"), by the platform's identity for that speaker, or as confirmed by a named person. A name the assistant proposes is shown as not confirmed until the person or the chair confirms it, and the confirmation is recorded.

No voiceprints, in any profile: OfRecord never builds a biometric model of a voice to tell speakers apart. Illinois' biometric privacy law, Canada, Quebec, and the EU make that a separate consent and liability, and channel and platform identity cover the need.

### 6. Consent before capture

This section binds OfRecord's own capture, paused (section 13), whenever an Organization turns it on. A platform's transcript carries the platform's own notice, and an uploaded one the uploader's.

Every captured meeting is treated as all-party, wherever its participants are. Botless capture triggers no platform notice, so OfRecord gives every notice itself, in layers, each logged as an audit event and printed with the Meeting in the Audit package:

1. a notice line in the invitation OfRecord sends, naming OfRecord, AI transcription, the speech provider, the purpose, retention, no training, and how to object;
2. a policy gate before capture, from the Organization's and the Process's rules (block, confirm, or override, on outside participants, a domain, a Process, or a title), the person's answer recorded with the rules that asked;
3. a spoken notice at the start, read by the person or played by the app, which lands in the transcript and reaches people who dial in or sit in the room;
4. a prompt to repeat it when someone joins late;
5. one-press acknowledgement for Members on the Meeting's page; others recorded as notified by the announcement at its time;
6. pause and stop at one press; an objection stops capture or leaves that speaker out; a participant's segments can be redacted later, the redaction recorded;
7. a capture indicator that cannot be hidden, and an automatic stop when no app holds the microphone.

Capture is a setting of the Organization and of each Process, a Process only tightening, so a review panel whose rules ban recording and AI runs in OfRecord with both off. A Meeting about several Cases is held to every one's Process, the strictest winning, and asked every one's rules (service E-5). Capture starts only once the server has recorded the gate's answer: the indicator says it is starting until then. While it is starting, only the capturing person's own channel is kept: the others' words are kept only once the notice is spoken and, where the settings ask, every Member has acknowledged, and only from where the notice landed. Turning capture off pauses every capture it no longer allows, recorded as a pause by the administrator, and a paused capture is not taken up again while it is off (wave 6 fix phase, SA-6 and SA-7). The database gates every write of a capture, not only the stream: a write keeps nothing unless its writer is the person capturing, the capture is starting or capturing, and capture is not off. The one exception is the last write of a stream the server settled to paused or ended, still only by the person capturing and only while capture is not off, since that stream stopped taking audio at the settle. A stream whose write finds the capture no longer live settles itself to the stored state and keeps nothing it holds, so a settle lost after its commit heals at the next write, at most a minute later (service E-6). **Accepted gap:** audio that reached a stream between a pause's commit and its settle, milliseconds in one process, can still be kept with that last write. Closing it needs the pause to record each channel's position, which the capture control does not carry yet. AI off is enforced where a model would read the meeting, not only shown: the assistant reads no transcript of a meeting whose AI is off (the Organization's setting or any Process of a Case it is about) and its coverage says so, OfRecord's own search hands the assistant none of its lines, no brief is made after its transcript, and drafting its minutes is refused, `meeting-ai-off` ("AI is off for this meeting, so the assistant does not read its transcript."; wave 6 fix phase, SA-1).

**The vendor may not reuse what it hears.** OfRecord and its speech provider take no training on and keep nothing of a meeting's content, by contract and by architecture (section 3), and the notice says so ([ADR 0009](0009-model-gateway.md), section 1).

**An attorney reviews the consent design**, the notice wording, and the terms before capture of anyone outside the Organization reaches general availability, and capture launches in the US first. Until then capture is offered only where every attendee is a Member.

### 7. Who sees what

| Part | Who reads it |
|---|---|
| The Meeting, its attendees, and its consent events | Members who can read every Case it is about |
| The transcript | Of those, the Members who attended it; a person recused from a Case never sees its segments |
| Your notes | The writer alone, until they add them |
| Enhanced notes, chat, and follow-ups not yet sent | The person they are for |
| An added transcript or notes, a frozen page | As Evidence on the Case is read |

An External Participant never reads a transcript, notes, or a Meeting, unless a part was added to a Case as Evidence they may read. A records officer reads private material only by exporting it under a legal hold (section 8), an act the audit log records.

### 8. Retention classes and legal holds

- **Adding is a records event.** Adding a transcript or minutes to a Case makes it part of the record, which follows the Case file's schedule and may be released under the Freedom of Information Act or a state's public-records law. The dialog says so, and the add is recorded with who and when. An added transcript is frozen into a Document Version, so the record holds an immutable file and the segments behind it stay disposable.
- **A retention class per kind of meeting material**, each with a records-schedule citation on the Process version: minutes and added transcripts follow the Case; an unadded transcript is intermediary material, deleted once the minutes are sent; Your notes are the writer's until added; kept audio follows its preset. Disposal is a job that records what it removed and under which class.
- **A legal hold stops every deletion path**: retention expiry, a person's delete, transcript disposal, a redaction that removes text, and the desktop app's local copies. A hold is scoped by Case, Meeting, custodian, and date range; a pending records request holds material the same way. No government customer gets capture until holds work.
- **A hold over a custodian freezes their private notes unread.** Their unadded notes stop being deletable, and no one reads them until a records officer exports them under the hold, which the audit log records. Deleting them under a hold would be spoliation, and litigation can reach them anyway.
- **As built (wave 6, slice F).** One database function decides what a hold covers, and every deletion path asks it ([Security](../security.md), Retention). A released hold protects for 30 days more, as Microsoft Purview's delay hold does. Words a writer or an app changes under a hold are kept unread until an export, as Purview's Preservation Hold library and Slack's legal holds keep edited versions. A transcript any reference cites was relied on, so it stays with the Case. Capture for a government customer, a government deployment shape or an Organization set up as a government body, stays off until holds work in the deployment.

### 9. Calendars, read only and by choice

Paused (section 13): built, off by default. What follows holds when an Organization turns it on.

A person may connect their own calendar, read only, so the Case can offer "an upcoming meeting on this Case" and a platform transcript can be matched to its meeting with no extra step. The calendar is the join key: a Teams meeting's join link resolves to the meeting whose transcript Graph serves. Each person opts in; an Organization setting allows it, on by default in SaaS and off in boundary profiles until an administrator turns it on. OfRecord reads only events the person links to a Case; it ingests no calendar, and holds no mailbox or contact scope.

### 10. The desktop app

Paused (section 13), with OfRecord's own capture, which it exists for. What follows holds when it ships.

Capture of a meeting's other side needs the computer's own audio, which a browser reaches only for a Chrome tab. So OfRecord has a desktop app for macOS and Windows: a Tauri shell around OfRecord's own web app, so the screens are the same code, with a small native capture helper per system that taps the meeting app's audio and the microphone without a virtual audio driver or administrator rights, and on-device transcription for boundaries and for Organizations that force it.

- **It is a client, not a server.** It talks only to its own OfRecord deployment's API, never to a speech provider or a relay.
- **Its local store holds soft data only**, as [ADR 0016](0016-the-workspace.md), section 8, says: encrypted at rest, its key in the system's key store and leased from the server, so a lost laptop locks itself when the lease runs out. Holds and retention reach it: it stops purging what a hold covers and sends what it holds, and a delete on the device is a request the server may refuse.
- **In a boundary** it updates only through the agency's device management, never from the vendor, and ships its on-device models inside its signed package, never downloaded ([ADR 0005](0005-agency-boundary-delivery.md), section 5). A machine policy file deployed by device management sets the lease, the offline allowance, and the audio rule.
- **It ships last in the wave**, behind the attorney's review (section 6). The browser and platform transcripts carry the loop until then.

### 11. MCP and outside clients

Meetings, transcripts, and pages join the MCP server as resources and read tools under the same row rules, each read recorded. No outside client starts, pauses, or stops a capture, reads Your notes, or connects a calendar: capture is a person's act on OfRecord's own page. A write a client makes from meeting material passes the gateway and the tiers ([ADR 0013](0013-assistant-and-outside-clients-draft-what-is-sensitive.md), section 3) as any other.

### 12. What this changes

- The [README](../../README.md)'s "not" list lets in meetings and working text that belong to a Case, and calendar reading only to link a meeting to one.
- [API and MCP surface](../api-surface.md), Excluded, no longer excludes meeting tools; it still excludes email and calendar tools and call recording by an outside client.
- [ADR 0014](0014-integrations-and-the-extension-platform.md), section 5: a Granola import is one more transcript source, on demand, not the plan.

### 13. Paused until a pilot shows demand

OfRecord's own meeting capture (sections 3 and 6), scheduling a meeting from a Case with an invitation that carries the notice (section 6, layer 1), calendar reading (section 9), and the desktop app (section 10) are paused. Paused means built and tested, kept working by the suite, and off by default in every profile: `meeting_capture` defaults to `off`, `calendar_reading` to off, and the case page offers linking a platform meeting and uploading a transcript, not scheduling or capture. An Organization's administrator may turn capture and calendar reading on where the profile allows them, and the rules of this record then hold as written. A pilot that shows demand, measured as the wave's measures count it, reopens them; until then no new work goes into them beyond keeping them correct. Teams transcripts through Microsoft Graph and an uploaded transcript stay on and are the near-term path; Google Meet and Zoom follow as connectors under [ADR 0014](0014-integrations-and-the-extension-platform.md), section 7.

## Alternatives considered

- **Building OfRecord's own capture, scheduling, and calendar sync now, paused (owner, 2026-10-19).** They rebuild what Teams, Outlook, and the platforms already do, and carry the largest legal surface of the wave (consent, holds over private notes, the desktop app), before any pilot asked for them.

- **Import first, capture later, rejected (owner, 2026-10-15).** An import brings another tool's output with none of the Case's context, so its notes cannot say which Requirement a remark bears on. The loop is what helps a decision.
- **Meeting bots, rejected.** Held in lobbies, a fee per hour, no federal authorization, and useless in a room.
- **Every platform now, rejected.** Each platform is its own permissions, admin consent, licence, government gaps, and failures, paid for ever. Teams first serves federal buyers and most corporate parents.
- **Voiceprints for speaker names, rejected.** A biometric consent and liability in several jurisdictions, for what channel and platform identity already give.
- **Audio kept by default, rejected.** Florida and Texas treat stored meeting audio as a record, and nothing in the loop needs it after the text.
- **One undivided meeting note, as Granola shows it, rejected.** One edited word makes a model's paragraph read as a person's; the record needs the three parts and stored spans.
- **Electron for the desktop app, not taken.** It ships a whole Chromium, which makes the installers agencies must allow-list large, and macOS still needs a native addon. Tauri uses the system's web view and keeps the screens shared.
- **End-to-end encryption of meeting content, rejected.** The engine, the assistant, holds, and records requests must read it, and a lost password would destroy a record.

## Consequences

- The consent design carries the legal risk of capture: an attorney's review, US first, and capture of outside people held back until both are done.
- Holds and retention classes become a gate for any government customer's capture, and a records officer's role joins the permissions.
- Speaker labels from OfRecord's own capture are the weakest of the sources; platform transcripts are better where they exist.
- Teams' transcript API varies by licence, tenant policy, and cloud; setup confirms it per tenant, and the boundary story rests on it.
- A transcript added to a Case is discoverable and releasable. Customers who will not accept that keep transcripts unadded, deleted after the minutes, or turn capture off per Process.
