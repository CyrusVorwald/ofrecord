# Product principles

Usability is the product; auditability is the substrate. Each rule is phrased so a change can be checked against it.

1. **Status is visible without asking.** Any list of Cases shows each Case's active Stage, its open Requirements, who each is waiting on, and whether anything is overdue, in the row.
2. **Nothing is silently overdue.** A passed deadline flags the Assignment, the Case, and the assignee's list, and emits an event. A scheduled job that fails to run raises an Assignment to its owner.
3. **Expectations are stated before work starts.** An Assignment shows what the Requirement needs, who else must act, and the deadline before the assignee begins. Nothing is refused at decision time that was not shown.
4. **Decisions show real state.** A decision write shows "sending" until the server confirms, then the confirmed result. Never optimistic. A bulk decision is N decisions, each previewed, confirmed by the server, and attributed on its own, never one optimistic write for all.
5. **Approve from a phone, from an email, without signing in** where the Requirement allows it. One screen with the Case summary and required Evidence above the buttons. Works without JavaScript; every action is a form `POST`; pages stay small.
6. **The main app is keyboard-first.** A command palette reaches every action, and "?" lists every key the page answers; lists navigate with arrow keys, or j and k, from the moment the page shows, without first tabbing to the list, and Back returns to the row it left; a row's menu opens from the keyboard as from a right press, with the same actions and keys; every Assignment can be completed without a mouse, and, from My work, one after another in sequence; the Inbox is read, cleared, and snoozed from the keys alone, as Linear's is.
7. **Rework loops are short.** A Return shows the requester what was asked, by whom, and why; resubmission reopens only the Requirements the Return named, and every other Decision stays valid unless the impact policy says otherwise. Where the Process names asks (assisted submission), the Return lists the specific things to fix and the resubmission is checked against exactly those.
8. **Every state is explainable.** "Pending" is not an explanation. Every Case answers what blocks completion, why each Requirement applies, why this person may act, and what a change would invalidate, in sentences from the same evaluation the engine uses.
9. **Audit surfaces appear when asked for.** History, hashes, Policy versions, and the Audit package are one click from every Case and never in the way.
10. **Plain language everywhere.** Findings, rule failures, confirmations, and errors are sentences a non-technical admin understands.
11. **Dense, fast, quiet.** No banners, no wizards after first run, no confirmations for reversible actions: a reversible change is made at once and said in a toast with Undo, as Linear and Gmail say one (ADR 0013). A reconfirmation is one tap; a rationale is required only on Return and Reject, and optional elsewhere; a reason is also required to submit past a held Check (assisted submission).

Surfaces: the main app is client-rendered and keyboard-driven. Emailed approval pages and the External Participant portal are server-rendered HTML with no required JavaScript. Offline, the main app reads from cache and disables decision actions with a visible reason.
