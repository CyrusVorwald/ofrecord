# Product principles

**Purpose.** The owner's correction (DECISIONS.md, 2026-09-12) as rules a reviewer can apply to a screen, an email, or an API response: usability is the product; auditability is the substrate and shows up in daily use only as the absence of fear. Each rule below is phrased so that a pull request can be checked against it.

## Rules

1. **Status is always visible without asking.** On any list of Cases, the current Stages, who it is waiting on, and whether anything is overdue are visible in the row. No click to find out where something is.
2. **Nothing is silently overdue.** Every deadline that passes produces a visible flag on the Assignment, the Case, and the assignee's list, and an `assignment.overdue` event. If a scheduled job fails to run, an Assignment is raised to the job's owner. Silence is a defect.
3. **Expectations are stated before work starts.** An Assignment shows what the Step requires (Forms, Evidence, Policies to cite), who else must act, and the deadline, before the assignee begins. A guard failure at completion for a requirement that was not shown up front is a defect.
4. **Decisions are honest about state.** A decision write shows "sending" until the server confirms and then shows the confirmed result. It never shows success optimistically, never shows a spinner without a cancel, and never appears to have succeeded when it has not (ADR 0003).
5. **Approve from a phone, from an email, without signing in.** Every approval and every task completion is reachable from the notification email through a magic link, on a phone, over a poor connection, in one screen, with the Case summary and the required Evidence visible before the buttons.
6. **The main app is keyboard-first.** A command palette reaches every action; list views navigate with arrow keys; every Assignment can be completed without a mouse. Routes preload on hover and focus.
7. **Rework loops are short.** A "Return" Outcome shows the requester exactly what was asked for and by whom, with the reviewer's note, and their resubmission goes straight back to the returning Step where the definition allows it.
8. **Audit surfaces appear when asked for, not before.** History, Evidence hashes, Policy versions, and the Audit package are one click away from every Case and are never in the way. A daily user should be able to work a full week without seeing the word "audit".
9. **Plain language everywhere.** Verification findings, guard failures, confirmation texts, and errors are sentences a non-technical admin understands. No codes, no engine words, no stack traces.
10. **Nothing feels like compliance software.** Dense, fast, quiet: one accent color, no banners, no wizards after first run, no modal confirmations for reversible actions, and immediate feedback on every keystroke. Any surface that makes an operator feel monitored rather than helped is a defect.

## Surface matrix

| Surface | Who | Rendering | JavaScript | Offline behavior | Sync |
|---|---|---|---|---|---|
| Main app | Members | TanStack Start, client-rendered after first load | Full; shadcn/ui; keyboard-first | Reads from cache; decision actions disabled with a visible reason (ADR 0003) | Query invalidation via SSE (Phase 1–2); partial replication later |
| Approval email | Members, External Participants | Server-rendered HTML email plus a server-rendered landing page | None in email; none required on the landing page (progressive enhancement only) | Not applicable; the page is one request | None |
| Portal | External Participants | Server-rendered HTML, themed per Organization | Minimal: form validation and file upload progress only | Page-level; no cache | None |
| MCP and REST | Clients | JSON and human-readable text | — | — | `get-changes` cursor |

Constraints on the email and portal surfaces: every page under 100 KB before images; every approval action is a form `POST` that works without JavaScript; magic links are single-use and expire; every page shows the Case summary, the Step's requirements, and the Outcomes as buttons, in that order.

## What "Linear-class" means here, concretely

- List of 1,000 Cases renders and filters in under 100 ms after data is loaded.
- Opening a Case from a list shows the Case shell instantly from cache, with history and Evidence filling in.
- Every list has a View: filters, columns, grouping, sort, saved and shareable.
- Command palette: `⌘K` anywhere; every operation in the [API surface](api-surface.md) that a user can perform is reachable by name.
- Notifications are batched per Actor per hour by default, with immediate delivery for Assignments with deadlines under 24 hours.

## Demo order

Demos lead with speed and clarity and close with the Audit package: a request submitted from the portal, routed in parallel, approved from a phone in an email, with the Case history and the package as the last screen. Never the other way around.

## Related

- [API surface](api-surface.md), [Process definition](process-definition.md) (guard failure messages), [Security](security.md) (magic links)
- ADR 0003 (write classes and offline behavior)
