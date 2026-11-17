# Interaction and design standard

Adopted 22 October 2026 (owner, 22 October; DECISIONS.md, Layers, not reveals, and the interaction standard). Holds every screen of the main app, the emailed pages and every build lane. Its checklist is the appendix at the end, and it is part of every parity review (CLAUDE.md, Read first).

## 0. How to use this

Each rule has an id (`ST-3`, `EF-2`), the rule itself, why it exists, the leader's evidence, and how to check it. A reviewer should be able to say **pass** or **fail** for each rule on a screen. A screen that fails any rule is behind, whatever its parity verdict.

**Check** gives the method: `story` (a Storybook play test, which Vitest runs in Chromium), `e2e` (Playwright against the production process, `desktop` and `phone` projects), or `review` (a person or reviewing agent, using the checklist in the appendix). **Enforced by** says whether a test or lint can hold the rule, or only review.

**Evidence.** Linear is the reference. Each rule states, in a line, what the leader does. The citations behind each line (the leaders' client code, file and line, and the measurements taken live on 11 October 2026 at 1440×900) are kept outside the repository, in the research folder (`~/dev/research/parity/wave-7/standard/`, beside the review that checked them), since the repository holds no vendor code and no paths into it.

Other leaders (GitHub, Slack, DocuSign, Ramp and Brex, Attio) are cited only where Linear has nothing comparable: email, outside participants, documents and approvals.

**Open measurements.** Values that only a live session with Linear can give are listed in section 15.

Repo paths are relative to the OfRecord repo root. `PP` means `docs/product-principles.md`.

### The six incidents of 22 October, and the rule each one fails

| What the owner hit | Cause in the code or spec | Rule it fails |
|---|---|---|
| An inline invite form pushes the members table down | client-architecture.md at 2c38c575, line 215: "opens an invite form above the list". The same pattern is used for New project (client-architecture.md at 2c38c575, line 219). Code: `apps/web/src/components/settings/members.tsx:167-178` | CT-2, ST-1 |
| The Return button moves when hovered | Hovering or focusing an Outcome sets it as intended (`decision-panel.tsx:339-340`). An intended Return then renders `ReturnAsks` **above** the row of Outcomes (`decision-panel.tsx:432`; `lib/return-asks.ts:50`; `return-asks.tsx:22`), which pushes the row down under the pointer | ST-1, ST-2, AX-1 |
| Fourteen presses to attach two files | client-architecture.md at 2c38c575, lines 42-48: one file at a time. Each file needs "What is it?", Choose file, the OS chooser, then a second press on "Add file". "Choosing a file uploads nothing" | EF-1, EF-2, IN-1 |
| Opening a document collapses the sidebar | client-architecture.md at 2c38c575, line 93: "The app's sidebar folds away while a document is open". Code: `apps/web/src/components/shell/app-shell.tsx:79-118` | ST-6, NV-3 |
| A false "draft changed" error on Submit | Confirmed: the assistant's Draft is compared whole, `expected_version` included, so an unedited Draft is refused with "This draft changed since the page showed it." (`packages/service/src/drafts/send.ts:71-78`; `drafts/operations.ts:129`; `apps/web/src/lib/draft-decision.ts:46-49`). The process editor's "This draft changed on another device" (`version-editor.tsx:223-233, 558-561`) is a second, unconfirmed path to the same kind of false notice | IN-3 |
| A settings page asks to confirm something nobody did | client-architecture.md at 2c38c575, line 227, and `components/settings/calendar.tsx:77`. The calendar is prefilled from the browser's time zone, then the page says "Until you confirm it, deadlines count in UTC" and offers Confirm | FB-4, CP-3, EF-6 |

---

## 1. Containers

Each kind of work has one container. Choose it by what the work is, not by what is easiest to build.

**CT-1. Change one value of an existing thing in place, or in a popover anchored to the value.**
- No edit mode and no Save.
- A property is a button. It opens the same picker its key opens.
- Single-value pickers apply on choice. Multi-value pickers stay open until Escape.
- **OfRecord exception (the record).** A value whose change is a command (`set-fact`), or that re-checks other cases (a Record value that open cases use), is still edited in place, but it is not applied on choice. The line under the field states the consequence from the dry run ("Changing Category requires Legal review to reconfirm."), and the change is sent by one more press once that line shows (client/case-page.md, The Case page). Linear has no value whose change reopens someone else's sign-off, so it has nothing to copy here.
- *Why:* the value stays where it is read, and one picker serves keys, menus and pointers.
- *Evidence:*
  - each property chip opens the picker that S, P, A, L and ⇧C open;
  - P then 2 sets priority, and the labels picker "stays open for more";
  - only values that are set are shown.
- *Check:* story (the picker opens from its chip and from its key; a choice closes a single-value picker). *Enforced by:* story.

**CT-2. An action on an existing thing that takes one or two fields opens in a popover anchored to its control.** It is never a form inserted above or below a list. Examples: Remind, Snooze, Reassign with a reason, Grant a role.
- The popover holds its field or fields, the consequence line (where the act has one), and the act's button, sent with ⌘ or Ctrl with Enter. If its content can outgrow the screen (for example, Return's list of asks), the list scrolls inside it and the field and button stay fixed.
- Below 768 px it is a bottom sheet (CT-7).
- Escape closes it, keeps what was typed (IN-2), and returns focus to its control.
- *Why:* inserting a form moves the content under the pointer (ST-1). An anchored popover keeps the person's place.
- *Evidence:*
  - the owner's rule of 22 October;
  - GitHub's review popover, a sheet on GitHub mobile;
  - Linear's pickers open over the content (support, not proof: the measurement shows nested palette pages, not that Linear never inserts a row).
- *Check:* e2e with `expectStill` (section 13) around opening it. *Enforced by:* e2e helper.

**CT-3. Creating a new thing opens a dialog**, centred horizontally, with its top between 10% and 15% of the viewport's height (Linear's palette sits at 13%). This holds when the form has one group of fields (CT-4).
- Focus goes to its first field.
- ⌘ or Ctrl with Enter submits. Escape closes it and returns focus to the control that opened it.
- This applies whatever the field count: Linear's invite has one field and is still a modal.
- One exception: creating a value from inside a picker, such as Linear's "Create new label".
- *Why:* creating adds a row to a list. A dialog keeps the list still and gives the form a clear end.
- *Evidence:*
  - the create-issue modal, with focus in "Issue title" and ⌘Enter to submit;
  - the invite modal "Invite to your workspace";
  - the palette box sits at y 117 of 900;
  - focus returns to the row after the palette or help closes;
  - creating a label from the picker.
- *Check:* review and story. *Enforced by:* a lint can flag a conditionally rendered `<form>` that is a sibling of a list or table (section 13).

**CT-4. The form's shape picks the container, not a field count**.
1. **Dialog** when the form is one group of fields and fits at 1440×900, with its drop zone and footer, without scrolling.
2. **Expanded**, the same component at full width with the sidebar kept, when the person presses Expand (⌃⇧F on a Mac, Linear's key, and Alt Shift K elsewhere; it works while typing) or is writing in a long-text field. Expanding keeps every value and focus.
3. **Page** when the form has sections, a table or repeating lines, or more than one screen of fields. This is read from the form's definition, so the form editor can show "Opens as a page".
4. **Phone:** a dialog's form is a full-height sheet with its own history entry: the whole visible screen, sized to the visual viewport so the keyboard never hides its submit, Back closing it and keeping what was typed (CT-7). A page-shaped form (3) is the page.
5. **One address for all three.** The dialog is its route shown as an overlay over the list. A reload, a link or another device opens it as the page, and Back closes it.
- No wizard: a long form is one page with its sections as headings, not a run of steps (`PP` 11). Its draft is kept (IN-2), and a failed submit gets a linked error summary (IN-5).
- Examples: the purchase request is a dialog. Subaward monitoring (24 fields in two groups), the form editor and the process editor are pages.
- *Why:* long work needs room, an address and a kept draft. A number the author must count is a rule nobody can apply the same way twice.
- *Evidence:*
  - Linear's in-dialog Expand and fullscreen create on V;
  - its "Save as draft";
  - Jira's dialog, which scrolls between a fixed header and footer; Jira Service Management's portal form, Ramp's procurement request and Airwallex's request, which are pages.
- *Conflict:* `DECISIONS.md` ("A new case is a page, not a dialog") was amended by the core-loop work (wave 7, slice 2): a new case is one address, a dialog over the page by the form's shape.
- *Check:* review, plus a unit test over the form model: a form with sections or a table never opens as a dialog. *Enforced by:* test.

**CT-5. A thing with its own identity, opened to be read or worked, is a page with its own address**: a case, a record, a process, a settings section. Opening it from a queue keeps the queue (NV-1).
- *Evidence:* the issue page; Back restores the row.
- *Check:* review. *Enforced by:* review.

**CT-6. Previewing from a list uses a peek or a side pane**, and focus stays on the row.
- In a queue (Inbox, My work), from 1280 px, the pane opens beside the list and follows j and k.
- In a browse list (cases, records), a peek is a card held over the list.
- *Evidence:*
  - peek shows in 14 ms, follows j in 17 ms, and focus stays on the row;
  - the Inbox split: j and k open the row in the pane at once, and Escape closes the pane.
- *Check:* e2e (focus is on the row after the pane opens). *Enforced by:* e2e.

**CT-7. On a phone (below 768 px), every popover, menu and alert dialog becomes a sheet, and a form's dialog becomes a full-height sheet with its own history entry (CT-4).**
- A short confirmation or a menu is a bottom sheet as tall as its content.
- A form's sheet is the whole visible screen, sized to the visual viewport, so the keyboard never hides the field or its submit, on iOS too, where the layout viewport does not shrink.
- Opening it pushes a history entry on the same address: Back closes it and keeps what was typed, which stays until it is sent or Cancel discards it.
- A menu's sheet has a history entry too, as Material's bottom sheets close on Android's Back (end of wave 7). Escape, the backdrop and Back pop it. An item pressed in it acts once the entry is popped: one that goes somewhere then goes from the page's own entry, so Back from there returns to the page as it was, and one that opens a dialog pushes the dialog's entry in its place. An item that must act inside the tap, as Copy link must for iOS's clipboard, acts at once, and the menu's close pops the entry. The sheet slides up from the screen's foot and leaves a strip of the backdrop above it; a submenu takes the sheet's place, with a Back row first. A row's long press opens the same sheet with its history entry (owner, end of wave 7: phone menus open as sheets; this replaces keeping it anchored as iOS does), as Slack's long press on a message opens a bottom sheet of its actions. On Android a long press usually starts selecting, so this is the owner's rule, not Android's. A combobox's list is a sheet too, the whole visible screen sized from the visual viewport, its search field pinned at its top and focused inside the tap that opens it, as iOS's pickers and Linear Mobile's selects are, so the keyboard covers neither the search nor the first options. One module holds every layer's history entry (`packages/ui/src/lib/layer-history.ts`), as client-architecture.md, Layers, not reveals, says in its invariant 6, so no layer or caller handles it by hand.
- *Evidence:*
  - Linear's fast-create dialog follows `visualViewport` for mobile keyboards;
  - DocuSign's "Ready to Finish?" bottom sheet.
- *Check:* the `phone` project is Chromium emulating a Pixel 7, which opens no on-screen keyboard and never shrinks `visualViewport`. So the e2e stands in for the keyboard: it focuses the sheet's field, resizes the viewport to 390×500, and asserts that the field and the submit are both inside the viewport (`e2e/layout-stability.spec.ts`). The sheet sizes from `visualViewport` (`--vvh`), not `vh`. iOS Safari is not in the test matrix, so a release check on a real iPhone remains review. *Enforced by:* e2e and review.

**CT-8. Every action a container offers is also a palette entry that opens the same container**, from one action registry. No action exists only behind a pointer.
- *Evidence:*
  - one action object feeds the palette, the menus, the keys, the selection bar and the shortcut panel;
  - nested pages in the palette.
- *Check:* review. A registry test can assert that every `useActions` id has a label and a group. *Enforced by:* unit test.

**CT-9. Decisions are not containers of their own.** A decision is made in the requirement's panel, with its conditions directly above it and the documents it cites beside it (NV-3). It never opens in a dialog or a separate page. Emailed pages are the exception: they are one page.
- *Evidence:*
  - GitHub's merge box, a checklist of conditions directly above the final action;
  - DocuSign's single-purpose signing page for outside people.
- *Check:* review. *Enforced by:* review.

| Work | Container | Phone |
|---|---|---|
| Change one value | In place, or a popover on the value | Bottom sheet |
| Act on a thing, 1 or 2 fields | Popover anchored to its control | Bottom sheet |
| Create a thing, one group that fits the screen | Dialog (one route, shown as an overlay) | Page |
| Create or edit with sections, a table, or more than one screen | Page with a kept draft | Page |
| Read or work one thing | Page with its address | Page |
| Preview from a list | Peek (browse) or side pane (queue) | Opens the page |
| Decide | The requirement's panel, documents beside it | Panel, decision bar at the bottom |
| Destructive or outside effect | Alert dialog, or a popover anchored to its control | Bottom sheet |

---

## 2. Stability

**ST-1. Nothing moves under the pointer or the focus.**
- **Hover and focus move nothing, anywhere on the page.** They may change colour, show a tooltip or another overlay, and prefetch. Every interactive element outside an overlay keeps its bounding box to within 0.5 px.
- **A press may move only what lies wholly below the pressed control**: elements in the same scroll container whose top edge is at or below the control's bottom edge before the press. It may also open an overlay. Nothing above it or beside it moves.
- What counts: every `button, a[href], input, select, textarea, [role=button], [role=tab], [role=option], [tabindex]` in the page, except elements inside the pressed control itself and inside an overlay (`[role=dialog]`, `[role=menu]`, `[role=listbox]`, a popover, a tooltip, a toast).
- *Why:* a target that moves gets missed or mis-pressed. The Return incident is this failure.
- *Evidence:*
  - Linear shows nothing at all while a write is pending, so no state change resizes a control;
  - the offline pill replaces a banner, "the layout does not move";
  - WCAG 3.2.1 (AX-1).
- *Check:* e2e with `expectStill` on every changed control: hover, focus, then pointer down. Stories catch only changes that React handlers make: their `userEvent` from `storybook/test` dispatches synthetic events, which never set CSS `:hover`, so a row that grows by a `hover:` class passes a story and fails the e2e. *Enforced by:* test helper. The handler lint in section 13 is a review prompt only, at `info` level.

**ST-2. Space is reserved for anything that appears.** A line that comes and goes keeps its height while its region is shown, or it renders below the controls it concerns. Examples: a confirmation, a field's error, "Sending", a hint, a draft notice.
- *Why:* content that comes and goes otherwise moves what follows it.
- *Evidence:* Linear's toasts and offline badge sit outside the flow. The repo already keeps the confirmation line's height (`decision-panel.tsx:436`).
- *Check:* `expectStill` with each state turned on and off. *Enforced by:* test helper.

**ST-3. Late data never pushes content down.**
- Results that arrive, live updates and newly loaded rows go below the current row, or replace a placeholder of the same size.
- A row added above the current row keeps the scroll anchored (`overflow-anchor`, or adjusting `scrollTop` by hand).
- The highlighted item in a list never changes because data arrived.
- *Evidence:* the repo's palette already keeps "results that arrive never move the highlight" (client/command-palette.md, The command palette). Linear's lists render from the local store with no loaders.
- *Check:* e2e (deliver a live event while a row is current; the row's box and the focus stay put). *Enforced by:* test helper.

**ST-4. Layout shift on load stays within budget.**
- Cumulative Layout Shift (CLS) is at most **0.02** per route load at 1440×900 and at 390×844.
- It is measured from navigation start until 2 s after the route is ready: focus has arrived (`focusArrival`) and no route loader or query is pending. "Network idle" cannot end the window, because the signed-in app holds one event stream open for as long as the page lives.
- On a cold load OfRecord reads everything from the server, since it persists nothing to browser storage (client-architecture.md at 2c38c575, line 21). Linear draws from a local database. The budget is the same, but meeting it means sizing what arrives late (ST-3, ST-5), not hiding it.
- Web Vitals calls 0.1 "good". The tighter budget follows from Linear drawing every page from local data, without a loader.
- CLS ignores shifts within 500 ms of an input. ST-1 covers those.
- *Evidence:* no loader was shown on any of 33 Linear navigations, even on Fast 3G.
- *Check:* e2e with `measureCls` on each main route (section 13). *Enforced by:* test.

**ST-5. Loading never resizes the page.**
- **No page draws an outline of what is coming** (already client-architecture.md, Read path). A route keeps the previous page until the next one is ready, and shows the loading bar only after 1000 ms (router `defaultPendingMs` 1000, `defaultPendingMinMs` 500). A route with its own frame keeps its header and crumbs above the bar.
- **A part that loads after its page has shown** (a pane, a feed, a section's list) holds a placeholder of the exact size of what replaces it, so its arrival shifts nothing (ST-4). It shows nothing for the first 350 ms, then one quiet static block or a spinner, for at least 500 ms. It never shimmers, and under reduced motion it never pulses (VS-8, which needs quality finding A-13's `animation-iteration-count: 1`). `Skeleton` from `packages/ui` may serve as that block, as shadcn ships it, only where its size matches the arriving content. Today it is used this way in `components/work/work-pane.tsx:367-375` and `components/case/comments.tsx:52-53`; each keeps its place only if its box equals what replaces it.
- *Why the deviation from "no skeletons":* Linear can show nothing because it reads from a local store. OfRecord reads from the network on a phone on a slow connection, so a part that is empty for a second or more must hold its space, or ST-4 fails.
- *Evidence:*
  - Linear's anti-flicker primitive, which shows a spinner only after a delay and then keeps it for a minimum time;
  - its list loader caret with `delay: 350`, and its content loader that, once shown between 900 and 1500 ms, stays to 1500 ms;
  - no skeleton design system, and `Suspense fallback={null}` in 51 chunks;
  - the loader-threshold recommendation.
- *Check:* e2e under Fast 3G (no loader flashes for less than 500 ms; `measureCls` holds while a pane loads). *Enforced by:* test, plus review of each `Skeleton` use against the box of what replaces it.

**ST-6. Nothing but the person changes the shell.**
- The sidebar, the panes and their widths change only when the person toggles them, or when the window crosses a width breakpoint.
- Opening a document, a dialog or a panel never folds or opens the sidebar.
- *Why:* the person loses navigation they did not choose to hide (incident 4).
- *Evidence:*
  - Linear's sidebar changes only at a viewport breakpoint (884 to 880 px) or with `[`;
  - its issue page folds the properties on the content width instead, keeping the sidebar.
  - Claude does collapse its sidebar when an artifact panel opens. The reference is Linear, and the case page already has a layout for a document beside the decision (client/case-page.md, Opening a document).
- *Decided (owner, 22 October):* the sidebar never folds. In the queue panes at 1440 the document takes the list's column (the list hides behind it, its row kept for Escape) and the decision stays fixed at the pane's foot. The content changes; the shell does not. This supersedes the core-loop design's fold while the viewer is mounted.
- *Check:* e2e (the sidebar's width is the same before and after a document opens). *Enforced by:* test, plus `noRestrictedImports` refusing `useSidebar` from `@ofrecord/ui/components/sidebar` outside `components/shell/` (a lint on a bare `setOpen` would match every dialog).

---

## 3. Effort

A **press** is one pointer press, one key or chord (⌘K counts as one), one drop of files, or one choice in the system file chooser. In the chooser, picking N files in one selection and pressing Open counts as two presses. Typing words into a field is entry, not presses, and is counted separately. In a text field, Enter, Escape, Tab and any chord with ⌘, Ctrl or Alt are presses; other keys are entry.

**Two paths, two counts.** Each budget holds for the pointer path and for the keyboard path separately. A task meets its budget only if both do.

**EF-1. One action is one press.**
- A reversible act never asks for a second press to confirm or "add" what the first press chose.
- Choosing a file adds it. Choosing a value sets it.
- A decision is one press once its confirmation is in view (FB-2). **A press sends exactly when the confirmation for that body was on screen when the pointer went down or the key was pressed.** Otherwise the button reads "Checking…", disabled, and the press is not queued. The dry run is asked for when the panel opens, and for Return and Reject when their popover opens. It is keyed on the Outcome, the asks and the condition, never on the reason's words, so typing never invalidates it. This replaces the repo's "Press Approve again to send it" (client-architecture.md at 2c38c575, line 38).
- *Evidence:*
  - in a Linear form's file field, files upload as soon as they are chosen, with no second step;
  - P then 2 sets a priority.
- *Check:* e2e press count (EF-2). *Enforced by:* test.

**EF-2. Each main task has a press budget, and an e2e asserts it.** Budgets are from a focused row or the open item. Linear's count is given where it has the same task.

| Task | Budget | Linear |
|---|---|---|
| Set one value (status, assignee, a fact) | 2 (key or chip, then value). A value that is a command or re-checks other cases (CT-1 exception): 3, the third once the consequence shows | S, then a number |
| Assign to me | 1 | I; above 15 issues at once it asks first |
| Decide the satisfying Outcome, no reason needed, from the open requirement | Pointer 1 (the Outcome). Keys 2 (D, then Enter) | Accept in triage: 1 opens the "Accept" dialog, then ⌘Enter, so 2 |
| Return or reject with a reason, from the open requirement | 2, plus the reason (Return opens its popover; ⌘Enter or the send). Keys: 2 or 3, then ⌘Enter | Decline: 2 opens the dialog, comment, ⌘Enter |
| Add N files to a requirement | 1 by drop or paste; 3 by chooser (Add files, then select and Open). A proposed type ("Quote?") costs nothing: sending with it shown is the person's assertion. Replacing a bound document costs 1 more (Replace or Add as new) | Drop or paste, or `/attach` then the chooser |
| Request a purchase with its quote, from the Inbox (whole task) | 6 by drop, 9 by chooser, including accepting two offered values | Not comparable |
| Create a thing | 2, plus typing (open, then ⌘Enter); +1 per field the person must change from its default | C, title, ⌘Enter |
| Invite people | 2, plus typing (open, send) | Same |
| Go to any case | 2, plus typing (⌘K, Enter) | Same |
| Open a cited document, then return to the decision | 1, then 1 (Escape) | Not comparable |
| Undo the last soft write | 1 | ⌘Z |
| Change a setting | 1 or 2 (control, value); no Save and no confirm | Fiscal month saves on choice |
| Clear an Inbox item and open the next | 1 | e |

- *Check:* e2e with `countPresses` (section 13) for each row. *Enforced by:* test.

**EF-3. Prefill from context.**
- A create opened from inside something takes that thing as its parent and scope: a case from a Project's list, a requirement from a case, an invite from an assignee picker.
- When there is no context, it takes the last choice (EF-4).
- **The record's limit.** Context may fill *where* a thing goes (its Project, Process, parent, kind). It never fills a value a Check compares or a rule reads (any field named by a Check's `compare.with` or by an `appliesWhen`), which is decidable from the definition. A value read from a document is offered under the empty field ("The quote says 1,050.00 USD · Use"), never filled. Any other filled value shows "from the quote" until the person touches it, and every accepted value records its source. A value that decides who reviews or what is checked is always the person's.
- "Invite and assign" may assign the invitee only to work they would be asked of anyway. It never grants a role the inviter did not choose in the same form.
- *Evidence:*
  - Linear's create takes the team from the targeted issue, then the project, then the breadcrumb, then the team the person last created in;
  - "Invite and assign" from the assignee picker assigns the invitee in the same act.
- *Check:* review and e2e (the open form shows the context's values). *Enforced by:* test.

**EF-4. Remember the last choice** of a place or kind (Project, Process, View, document type in a picker) in a create or a picker. Keep it per person, in their synced preferences, not per tab. Never remember a value the record is judged by: an amount, a vendor, a deadline, a reason, a condition, an Outcome. Linear remembers the last due date; OfRecord does not, since a deadline carried from the last case is a claim nobody made.
- *Evidence:* Linear's create remembers the team last chosen, and its date picker the due date last used.
- *Check:* e2e (create twice; the second create opens with the first one's choice). *Enforced by:* test.

**EF-5. Take what the system can read from the input**:
- a file's name from the file;
- a document's type from what the requirement accepts, and the missing type first;
- names from email addresses;
- the time zone from the browser.

Show the inferred value on the result with one-press correction: a chip with a menu on the added file. Never ask for it in a form first.

**What may be applied, and what only proposed**:
- A value fixed by a rule is applied with no mark. Example: the only document type the requirement still lacks, or the only type it takes.
- A value guessed from a file name or by a model is *proposed*, shown as one ("Quote?", muted, its menu one press away). A model's guess below its Check's threshold, or with `steering_suspected`, is not proposed; the chip asks "What is this?".
- Sending with a proposal shown is the person's assertion. The binding stores its source (`type_source`, and the `check_run_id` when it came from a Check). The approver sees the source on the evidence row only when it was not a rule.
- A proposal that would replace a bound document is never applied by a drop. It needs a press: Replace or Add as new.
- *Evidence:* Linear names each upload from `file.name`; WCAG 3.3.7, redundant entry (AX-9).
- *Check:* review and e2e (adding a file asks no question when the requirement accepts one type, or when one is missing). *Enforced by:* test.

**EF-6. Never ask the person to confirm a value they did not choose.** A default is in force and shown as the setting, with Change. Nothing waits on a confirmation of a default.
- A default the record depends on (the working calendar that counts deadlines, a retention period) is written to the Organization's history when it is applied, with its source: "Working calendar set to America/New_York from Avery Admin's browser when the organization was made." So an auditor can tell a chosen setting from a default, and nobody is asked to vouch for either.
- *Why:* asking to confirm something nobody did makes the person check work the system did (incident 6).
- *Evidence:* Linear's fiscal month is a select set to its default that saves on change. Its region says "Set when a workspace is created and cannot be changed" and asks nothing.
- *Check:* review. *Enforced by:* review. A lint can ban the button label "Confirm" in settings components.

**EF-7. A repeated create offers "Create more"**, which keeps the dialog open and clears it for the next.
- *Evidence:* Linear's create-issue dialog has "Create more", which keeps it open and clears it.
- *Check:* review. *Enforced by:* review.

---

## 4. Input

**IN-1. Files arrive by drop, paste or chooser, several at once, in the place they belong.**
- The drop target is the whole surface that owns the files: the requirement's detail, the case page with a requirement open, the dialog. The section is outlined while a file is dragged over it.
- Paste of files works in that surface's fields.
- The chooser is one button that takes `multiple`.
- Each file uploads as soon as it is chosen. It becomes a row with its name, its inferred type (EF-5), its progress, Remove and, where order matters, reorder.
- Adding evidence is a command. Each row says "Adding" until the server confirms it, and is never shown as added before then (FB-2).
- Drag has the chooser as its alternative (AX-8).
- *Evidence:*
  - Linear's form file field takes several files by drop or paste, uploads each on choice, and shows each file's status with remove and reorder;
  - the editor's file input takes `multiple` and the editor accepts drops;
  - a local preview shows before the upload ends, and the bytes go by signed URL;
  - for evidence, Brex states the requirement at the input in a sentence.
- *Check:* e2e (drop two files on the requirement detail: two rows, then two "Just added" items; 1 press). *Enforced by:* test, plus a lint requiring `multiple` on `input[type=file]` in `apps/web`, with two listed exceptions in `biome.json`, each one file by what it is (final review S13, re-checked 31 October): an import reads one table (`imports/import-upload.tsx`), as Attio's and Airtable's imports take one CSV, and a meeting holds one transcript (`meetings/upload-transcript.tsx`), as Granola's and Zoom's upload one. A third is not added: a flow that takes one file names its reason here first.

**IN-2. Text is kept as it is typed.**
- Every multi-line field keeps its unsent text on the server, about a second after the last key, and brings it back on any device.
- Nothing typed is lost to Escape, navigation, a resize or a refused send.
- There is no Save for a draft.
- *Evidence:*
  - Slack syncs a composer's draft after 1000 ms;
  - Linear batches saves, four for about 140 characters.
- *Behind:* a page's save turned back, or refused while someone else wrote, after the page closed is kept in the tab's memory only, so a reload before the page is opened again loses it with no question (`use-page-writing.ts`, `keptAfterClose`); keeping the outbox across reloads closes it ([Pages](client/pages.md)).
- *Check:* e2e (type, reload, see the text). *Enforced by:* test.

**IN-3. A draft never reports a false conflict.**
- A client never treats the echo of its own write as someone else's change. Each kept draft carries the writing tab's id and a revision number, and a tab ignores an arrival with its own id.
- "Changed on another device" shows only when the arrival comes from another tab or device, and that writer changed the draft since this tab's last confirmed revision.
- Text from two writers merges where it can.
- A comparison that decides "changed" covers only what a person can change. Bookkeeping fields (`expected_version`, timestamps, ids) are left out through one shared helper, on the server and in the browser alike (the confirmed cause of incident 5).
- A real conflict on a decision or a version is the server's 409, with its `changes` (client-architecture.md, Write paths).
- *Why:* a false conflict teaches people to ignore real ones (incident 5).
- *Evidence:*
  - Linear matches the server's echo of its own transactions and rebases pending edits on incoming changes, with no notice;
  - documents merge concurrent edits by Yjs, with no conflict;
  - issue properties are last writer wins per property.
- *Check:* e2e (type without stopping for 10 s while each kept save echoes back; no notice shows; a second browser context's edit does show it). *Enforced by:* test.

**IN-4. A form has one Submit**, and per-field saves are never mixed into it.
- The primary button names the act ("Invite 3 people", "Update 2 values").
- ⌘ or Ctrl with Enter presses it.
- It is disabled only while it is sending, while offline (saying why), or while nothing has changed. It is never disabled because the form is not yet valid.
- Pressed, it shows "Sending" at once when the form is valid. When the browser's check by the contract refuses the form, nothing is sent for commit: the problems show at once instead, and the server's dry run adds what only it knows in the same round (IN-5; owner, 24 October).
- *Evidence:*
  - ⌘Enter submits create;
  - "Send invites";
  - Linear and Attio check a form by its schema in the browser and block the send while it fails.
- *Check:* review and story. *Enforced by:* story.

**IN-5. Forms are validated as the forms rule says** (client-architecture.md, Checking a form).
- TanStack Form holds every form with more than one field.
- The server's zod contract is the one full validator, and it returns every problem in one reply.
- The browser checks the request by the same contract schema before sending it, and refuses it at once when the contract does (owner, 24 October, superseding "checks before submit never block the send"). In the same moment a dry run asks the server for what only it can find, and those problems merge in, so every problem still shows in one round. zod reaches the browser only in a chunk loaded once the page is idle, never in a first load, and no contract text ships (client-architecture.md, Checking a form).
- Check on submit first. After a failed submit, re-check or clear a field as it changes.
- Never check on blur, and never while typing before the first submit.
- Problems show at their fields. Problems that belong to no field show in one alert at the top.
- A short form moves focus to its first problem. A long form gets a linked error summary that takes focus.
- *Evidence:*
  - Attio's forms set a field's problem from the server and focus it;
  - Linear's settings name field saves on blur. It refuses an empty name with a *toast*, "Workspace name can't be empty", and puts the old name back. OfRecord deliberately differs: the problem shows at the field (FB-3). This is a single field, which IN-5's form rules do not govern.
- *Check:* story (submit an empty form: every problem shows at once and nothing is sent for commit; the dry run's refusal joins it; typing clears a field's problem: `Settings/Projects` CheckedInTheBrowser and MergedWithTheServer) and e2e (`forms-instant.spec.ts`: an empty New case's problems within 150 ms of the press (about 35 to 50 measured), no commit request). *Enforced by:* story, e2e, and the client-build check that fails on zod in a first load or contract text anywhere.

---

## 5. Feedback and write classes

The class decides the feedback. The repo's lint already requires every write to be classed soft or command (`CLAUDE.md`, "Rules lint enforces").

**FB-1. A soft write is optimistic.**
- It is painted at once, with no pending sign. One exception: words other people will read (a comment, a reply) show a quiet "Sending" on the item until the server has it (client/case-page.md, Comments, as Slack does).
- **It is said in a toast only when the person might not see it happen**: the item leaves the view (Done, snooze, delete, move), the act was made by a key on a row or from the palette, or it changed several rows. A value changed in place, where the person is looking, gets no toast. ⌘Z still undoes it, and says so in a toast ("Undone: set Category to Equipment").
- A toast names the act and its object (CP-5), offers Undo where the act can be undone, stays 8 s at the bottom right, and pauses while hovered, focused, or the window is in the background (client-architecture.md, Toasts and undo).
- ⌘Z presses the newest Undo, and undoes the newest soft write of this tab even when it showed no toast.
- **Undo is a new write, recorded as one.** It never removes the history entry it reverses ("Undone by Riley Requester").
- **The toast is never the only way back** (WCAG 2.2.1, Timing Adjustable): what its Undo reverses can also be reversed after it closes, by the opposite act (Release, Restore, Unfollow) or from the item's history. A held delete (`useHeldWrite`) that is sent when its toast closes leaves the item restorable afterwards, or it does not use a toast.
- *Evidence:*
  - the row is painted 14-21 ms after Enter, and "Nothing" shows while the write is pending: "A write shows no toast unless it is undone";
  - ⌘Z undoes "the latest action, even one that showed no toast", and adds a toast confirming it; Linear's delete toast has no Undo button;
  - "Undo set priority of DX-44 to Urgent." is the toast *after* ⌘Z, and each undo is a new forward write;
  - Inbox delete shows "Notification deleted · Undo" because the row leaves;
  - Assign to me by key shows "Assigned to you" because the person may not see the row;
  - the toast is 384 px at the bottom right and lasts about 8.5 s; Linear restarts its timer after hover, OfRecord resumes it.
- *Decided (owner, 22 October):* toasts follow Linear. Product principle 11 is amended to this rule.
- *Behind:* an edit made in place still shows its toast with Undo (the always-on names, `NameSetting`), because ⌘Z today reaches only a toast: `components/toaster.tsx` presses the newest toast's Undo. Dropping the toast would drop both Undo and ⌘Z. The fix is shared: a per-tab stack of the newest soft writes in `lib/writes.ts` that ⌘Z reads whether or not a toast showed; then the in-place toasts go.
- *Check:* story (a value set in place shows no toast; Done shows one; ⌘Z after an in-place change undoes it). *Enforced by:* existing `useUndoableWrite`, plus review.

**FB-2. A decision, or any write with an outside effect, shows its pending state on its own control and is never optimistic.**
- Outside effects include an email or notice sent, an export, a legal hold, a role change that re-routes cases, and adding evidence.
- "Sending" shows at once, with a spinner after 300 ms. The control is disabled against a second send.
- The result shown is the server's.
- **A decision has no Undo.** Reversing one is a reopen and a new decision.
- **Another command may offer Undo only as the opposite command**, sent afresh, judged by the engine as any command is, and recorded as its own entry: Assign to me and its Unassign, a reassignment and its reverse (client-architecture.md, Toasts and undo). It shows "Sending" like the first. An act with an outside effect that has already left (an email sent, an export downloaded) offers no Undo.
- The same applies to settings that change who may act or what the record keeps: a role, a grant, a permission, retention, a legal hold, the working calendar. A grant, retention and a legal hold are never painted before the server confirms them: the control says "Saving…" until it answers, and the change may be undone by the opposite write. The permission modes' selects, a role's export box, and the working calendar's time zone, holidays and working days show the pick from the write's own input, greyed, with "Saving…" (below). Decided by the owner on 22 October, narrowing "administration" in client-architecture.md, Write paths, and principle 4's soft-write line.
- A setting's control (a select, a box) shows the choice being saved, greyed, taking no other while "Saving…" shows, its list not opening by a key, a tap or a click, and goes back to the stored one if the server refuses (owner, 1 November; widened 15 November, quality web-20). It stays focusable (`aria-disabled`), since a control disabled under focus drops it to the body.
- *Evidence:*
  - Slack never applies approvals from another system optimistically: the pressed button shows busy, then becomes a disabled button that states the outcome;
  - DocuSign dims the page with a spinner until the server confirms;
  - in Linear, the comparable act is optimistic. This is a deliberate difference (`PP` 4).
- *Check:* story (pending state on the pressed control; nothing else changes until the answer). *Enforced by:* existing `useCommand` and `CommandButton`, and the soft-or-command lint.

**FB-3. Errors appear where they happened**: at the field, beside the control, or in its section, in the server's sentence. A toast never carries a problem, except for an Undo the server refused, a write whose control is gone, or a toggle drawn as an icon alone, which has no line beside it, such as the Follow bell refused or offline.
- *Evidence:* Linear's rejected writes and failed undos are silent, and its settings say a refused value in a toast. Both are gaps OfRecord does better on, and client-architecture.md, Write paths and Toasts and undo already require it.
- *Check:* story. *Enforced by:* `say` has no error kind (`apps/web/src/lib/toasts.ts`), so the lint is `noRestrictedImports` refusing `@ofrecord/ui/components/toast` outside `lib/toasts.ts` and `components/toaster.tsx`, so every toast goes through `say`, plus review of what each `say` says.

**FB-4. Ask for confirmation only for a destructive act that cannot be undone, or one with an outside effect, and never about something the person did not do.**
- A reversible change of one item is never confirmed.
- **A bulk act on more than 15 items is confirmed** even when it is reversible, naming the count ("Assign 23 requirements to yourself?"). Linear does the same for Assign to me.
- **A decision confirms by showing, not by asking.** Its consequence line sits under the Outcome, tied by `aria-describedby`, from the dry run (EF-1). That is its confirmation; it never adds a dialog.
- The confirmation states the consequence in a sentence.
- Its default button is Cancel.
- It is an alert dialog, or a popover anchored to the control. It is never a line inserted into a list.
- *Evidence:*
  - "Delete this comment? … You cannot undo this action.";
  - delete-issue states where the issue goes;
  - Undo itself asks first only when its context is gone: more than 5 minutes old, done on another page, or undoing a creation;
  - changing the workspace URL, which breaks links, opens a modal with Update;
  - Brex's confirmations state the consequence.
- *Check:* review, using the checklist line "every confirmation names an irreversible or outside effect the person just asked for". *Enforced by:* review. A lint can ban `window.confirm`.

**FB-5. Every state has one message, in one place.** A fact about a case is said once, in the engine's sentence (client/case-page.md, The Case page). The same state is never said both in a banner and at the control.
- *Evidence:* Linear's single offline pill; client-architecture.md, Write paths.
- *Check:* review. *Enforced by:* review.

---

## 6. Navigation

**NV-1. Opening from a queue keeps the queue. Opening from a browse list goes to the page, and Back or Escape returns to the same row, current and focused.**
- Queues are the Inbox and My work. From 1280 px they open the item in the pane beside the list, which keeps its width (`--container-list`, 29.5 rem).
- *Evidence:*
  - the Inbox split;
  - Back restores the row, which each tab remembers.
- *Check:* e2e (open, then Back; the same row is focused). *Enforced by:* test.

**NV-2. Escape climbs one layer at a time**: menu, then dialog, then document, then selection, then pane, then requirement, then Back to the list.
- *Evidence:* Linear's Escape climbs one layer at a time, and "Back: Esc". Already client-architecture.md, Keys, row menus, and the action registry.
- *Check:* e2e. *Enforced by:* test.

**NV-3. A document opens in place, beside what the person is deciding, without changing the shell (ST-6).**
- From 1280 px, the document takes the main column and the decision keeps the rail.
- Narrower, it takes the page, with a bar for "Decide on".
- One Escape closes it and focus returns to the control that opened it.
- *Evidence:*
  - Linear's properties fold on the content width, not the viewport;
  - Obsidian opens any view beside, with per-container rules;
  - Brex puts each unmet requirement next to the input that satisfies it.
- *Check:* e2e (open a document at 1280 and 1440: the sidebar's width is unchanged and the decision is visible). *Enforced by:* test.

**NV-4. Anything a person would share or come back to is in the address**: the tab, the requirement, the document, filters, the order, the open form. A link restores it exactly, and focus lands where the person would act.
- *Evidence:* the repo already does this (client/case-page.md, The Case page). Linear's tabs keep `location.search` and `state`.
- *Check:* e2e (deep link to `?requirement=…&file=…` opens both, with focus on the document's name). *Enforced by:* test.

**NV-5. Emailed links open the exact act.** In the app, the requirement opens with focus on its decision. On the emailed page, the case summary and required evidence sit above the buttons, with no sign-in where the requirement allows it.
- *Evidence:* DocuSign's outside signer needs no account and gets one page with one Finish; Brex approves bills from email without sign-in. Already `PP` 5.
- *Check:* e2e (`phone-no-js`). *Enforced by:* test.

---

## 7. Keyboard

**KB-1. Every action can be reached from the keyboard**: by its key, its palette entry, or the row's menu (Shift with F10). All three come from the one registry.
- *Evidence:* Linear's one action object feeds its key, its palette entry and its menus.
- *Check:* review, plus a registry unit test (every action has a palette label; every row menu item is a registry action). *Enforced by:* test.

**KB-2. "?" and ⌘ or Ctrl with "/" open the list of keys that work on this page now.** Linear's ⌘/ panel lists all 922 lines whatever the page, and its "?" opens a help menu. OfRecord keeps the shorter list on purpose (client-architecture.md, Keys, row menus, and the action registry).
- *Check:* story. *Enforced by:* story.

**KB-3. One key has one meaning in each scope, and Linear's meaning wins where both apps have the act.**
- C creates. ⌘K opens the palette. ⌘Z undoes. G then a letter goes somewhere, within 1.2 s. Number keys choose in a picker. j and k move. x selects. I assigns to me and, pressed again, unassigns (Linear's I), replacing the repo's t and Shift T when "Take" becomes "Assign to me" (CP-1).
- Off a Mac, a chord the browser owns as its own shortcut moves from Ctrl to Alt (`commandOrAlt` in `src/lib/actions.ts`), and a chord it does not own stays on Ctrl: ⌘J is Alt J, since Ctrl J opens the browser's Downloads. Where the Alt form of a chord is a browser's too, the key drops Shift off a Mac: Insights is Alt I, since Ctrl Shift I opens the developer tools and Alt Shift I Chrome's and Edge's feedback form. Whether the browser owns a chord is read from the browsers' own lists of their shortcuts, and from Firefox's key definitions in its source. On a Mac, Control is held apart from Cmd, as Linear holds them: Expand is ⌃⇧F there, Linear's key, and Alt Shift K elsewhere, since Ctrl Shift F opens Firefox's Add-ons Manager and Alt Shift F is Linear's Clear all filters. The palette's ⌘K stays Ctrl K although the browser lists it, as Linear's does (the one exception).
- **No new single letter may send a command.** A single letter may move, select, open, focus or make a soft write. Assign to me is the one command on a single key, because it only changes who is asked and its opposite undoes it (FB-2). A decision is never on a single key: D and the number keys focus or open, and Enter sends.
- A page key never fires in a field, a dialog or a menu, unless the action opts in.
- Collisions fail a test.
- *Evidence:*
  - the window key manager runs the newest screen's handlers first and skips handlers while an input has focus, unless a handler opts in;
  - the go-to window ends between 1000 and 1200 ms.
- *Check:* a unit test over the registry that refuses two actions with the same key, scope and rank. *Enforced by:* test.

**KB-4. Focus goes where the person will act, and returns where it came from.**
- An opened dialog focuses its first field.
- A decision turn focuses the satisfying Outcome.
- A closed layer returns focus to its opener, or to the row, or, when its act took the row away, to the row's neighbour.
- Focus never falls to `body`.
- Tab order follows reading order. There is no positive `tabindex`.
- *Evidence:* focus in "Issue title" on create; Linear and OfRecord both return focus to the row after the palette or help closes, OfRecord's the better of the two. Already client/case-page.md, Opening a document (`focusShown`).
- *Check:* story and e2e. *Enforced by:* test, plus a lint banning `tabIndex` greater than 0.

**KB-5. A held key sends once.** j repeats, x selects once, and a command fires once.
- *Evidence:* measured side by side, a held j repeats in both apps and a held command key fires once.
- *Check:* e2e. *Enforced by:* test.

**KB-6. Keys are shown where the act is offered**: in the palette row, the menu item, the tooltip and `aria-keyshortcuts`. They are hidden below 768 px.
- *Evidence:* palette rows carry key chips.
- *Check:* review. *Enforced by:* review.

**KB-7. Single-letter keys can be turned off.** WCAG 2.1.4 (AA) requires single-character shortcuts to be possible to turn off or remap, unless they work only while their component has focus.
- OfRecord's j, k, t, d, c and x are page-wide, so Preferences has a "Single-key shortcuts" switch, on by default, kept for the Member on the server so it holds on every device (wave 7). Off, no key typed alone acts, sequences (G then W) and signs ("?", "[") included.
- With the switch off, every action keeps its palette entry and any chord (⌘K, ⌘Z, ⌘Enter, Shift with F10), so nothing becomes unreachable.
- *Evidence:* GitHub, Settings, Accessibility, Keyboard shortcuts, "Character keys": on by default, and turning it off leaves shortcuts with a modifier working (docs.github.com, "Managing accessibility settings", checked 22 October 2026). Gmail keeps its single-key shortcuts off until a person turns them on. Linear has no such switch in build 1.32.4 (none found in the cached code).
- *Check:* e2e (with the switch off, j does nothing and ⌘K still works). *Enforced by:* test.

---

## 8. Copy

**CP-1. Name the thing and the act in the person's words, never the model's.**
- Use the requirement's own name ("Budget review"), not its kind.
- Say "Assign to me" and "Unassign me", not "Take" and "Release", and "Anyone in Approvers", not "pool". History says "Sam Lee assigned themselves Budget review."
- The internal words, banned from labels and fixed UI sentences: "unsent words", "evaluation", "pool", "claim", "binding". "assignment" stays for now: the glossary lists it among the product's common nouns (`docs/glossary.md:223`), so removing it from the UI is a glossary change, made only where a sentence reads better without it. "take" and "release" are banned as labels only, since both are ordinary English elsewhere ("This may take a minute").
- A model noun appears only where it is the visible object the person manages, such as a role on the Roles page.
- *Evidence:* Linear says "Assign to me" and "Un-assign from me" and "Change status…".
- *Decided:* the glossary says "take" and lists "assign to myself" under Not. The owner approved "Assign to me" on 22 October with the core-loop work, and the glossary row changes with the code, in that work; until then the glossary and the product say "take". "Waiting on" stays the word for whose turn it is (`docs/glossary.md`).
- *Check:* the glossary's Internal words table, which `tools/biome/internal-words.grit` refuses in copy ("take" as a label alone; "release" stays a legal hold's own act). *Enforced by:* lint, and the engine's `writing.test.ts`.

**CP-2. One message per state** (FB-5). A screen has one sentence for "you are offline", one for "waiting on you", and one for "sending".
- *Check:* review. *Enforced by:* review.

**CP-3. A suggestion is never shown as the setting.**
- A value that is in force is shown as set.
- A value the system or the assistant proposes is labelled as a suggestion, such as "Suggested: Eastern time", with Use. It changes nothing until Use is pressed.
- Apply the creator's zone when the organization is made, and show it as set with Change (EF-6).
- *Evidence:* Linear's AI-suggested view name is offered in the form, not applied. An Agent's proposal sits below the evidence (`PP` 12).
- *Check:* review. *Enforced by:* review.

**CP-4. Hide what the person can never do; disable, with the reason, what they cannot do now.**
- An act the reader's role never allows here is absent, with nothing explaining the absence (client/case-page.md, Changing a case's route).
- An act they could take but not now (offline, sending, a prerequisite missing, a file still uploading) is shown disabled. It stays focusable (`aria-disabled="true"`, not the `disabled` attribute), and its reason is a sentence that is its description (`aria-describedby`) and shows beside it when it has focus or is pressed (`OfflineNote`, client-architecture.md, Write paths).
- In the palette and menus, a disabled item is listed with its reason in place of its detail (client/command-palette.md, The command palette).
- *Evidence:* Linear lists an action it cannot run with its reason, such as "You don't have access to this team's settings".
- *Check:* story (every control with `aria-disabled` has a non-empty `aria-describedby`; no `disabled` attribute on a button that has a reason). *Enforced by:* story.

**CP-5. Toasts name the act and the object** ("Snoozed Case 8 until Monday 9:00"). A confirmation names its consequence (FB-4).
- *Evidence:* Linear's toasts name the act and the object ("Undo set priority of DX-44 to Urgent.").
- *Check:* review. *Enforced by:* review.

**CP-6. Sentence style is the glossary's**, and the lint holds it:
- "How the product writes": lowercase common nouns, unquoted names, sentence case, short sentences, no em-dashes (`docs/glossary.md:219-243`);
- the words that never appear (`docs/glossary.md`, Words that never appear; `tools/biome/banned-field.grit` for API fields);
- the engine's sentences (`packages/engine/src/writing.test.ts`).
- *Enforced by:* lint and test, as today.

---

## 9. Visual language

**VS-1. Density.**
- List rows are 44 px at every width. Titles are 13 px at weight 500 (`--text-row`). Meta, counts and dates are 12 px in the muted colour.
- The page header is 44 px. The sidebar is 220 to 230 px.
- No row grows on hover.
- A row that must show more (every open requirement of a case, `PP` 1) adds whole lines at the row's line height, from 44 px. It never clips, and it is the same height on hover, focus and selection.
- **VS-1a. Two-line rows.** A row whose title stands over a line of meta (the Inbox, My work, Drafts, a settings row with its standing line: an app, a webhook, a member, an export) is 56 px from 768 px: 12 px above and below two 16 px lines that touch, and a whole 16 px line more for each line more it says (a snoozed notice's "Snoozed until"). On a phone it is at least 44 px.
- **VS-1b. Rows that hold controls.** A row's own controls (a member's role chips, Download, a row's menu) sit within its lines, drawn into the line by a negative margin where they are taller; where they wrap, as a member's many role chips do, each row of 24 px controls (WCAG 2.5.8's least target) adds its own row, and the row is held to its base height at the least. A row that is a form, with fields and its own sentences (a legal hold, a connection, a permission rule, a version with its facts), is no dense list row and keeps its own height.
- *Evidence:* rows 44 px; type by use; header 43.5 px and sidebar 220 px token; Linear's Inbox rows are two lines, 55 px (owner's measure, 31 October), which VS-1a rounds to whole 16 px lines with OfRecord's 12 px padding.
- *Conflict:* client-architecture.md at 2c38c575, line 143, made a wide case-list row 36 px. Section 12 supersedes it; the case row measured 37 px with 14 px titles until the eow-f lane (owner, 31 October).
- *Check:* story. *Enforced by:* test: `expectRows` and `rowStandardStories` (`apps/web/src/testing/rows.ts`) hold each dense list's rows to VS-1, VS-1a and VS-2 at 1440 and 390 in its stories: the case list, the records table, My work, the Inbox, Drafts, the audit log, imports, exports, members and outside participants, apps, webhooks, projects, delegations, roles, the processes, forms and policies lists, the Requirements and Decisions lists, and New case's process choice.

**VS-2. Type scale.** Only the named steps:

| Step | Use |
|---|---|
| 12 px (`text-xs`) | meta, counts, section labels |
| 13 px (`text-row`) | the titles in dense lists and the sidebar, from 768 px only |
| 14 px (`text-sm`) | body and controls in the main app |
| 16 px (`text-base`) | the standing sentence and reading text: a requirement's explanation, a reason, a comment, a document's text; on a phone, every row, field and control |
| 18 px (`text-lg`) | page headings |
| 20 px (`text-xl`) | case title |

- Weights: 400 for text, 500 for row titles and labels, 600 for headings and the case title.
- **Below 768 px nothing is under 16 px but meta (12) and counts.** A field under 16 px makes iOS Safari zoom the page when it takes focus, and a phone reader is the person deciding from a meeting. OfRecord's phone users include members of the public, who have not chosen a dense tool.
- **The emailed and outside pages read at 16 px**, with 44 px targets, at every width (section 16, OP-1).
- *Why 13 and 14, not 13 everywhere:* Linear sets list titles at 13 and its controls at 12 to 13, for people in the tool all day. OfRecord matches 13 where it is that tool (dense lists on a desktop) and keeps 14 for the body, because many of its readers decide a few times a week and read every sentence of a case. That is a stated deviation, not a gap.
- Linear's issue title is 24 px at 600, and its editor is 15 px at 450, a weight only a variable font gives. Geist is variable, so 450 is available. Using it is an open choice.
- *Check:* the existing token test (no arbitrary values). *Enforced by:* test.

**VS-3. Spacing** uses Tailwind's 4 px steps only, with no arbitrary values (already tested).
- Radius: 8 px for controls (`--radius` 0.5 rem, equal to Linear's `--control-border-radius`), 12 px for the raised content panel and overlays, and full for pills.
- *Evidence:* Linear's control radius is 8 px.
- *Check:* test. *Enforced by:* test.

**VS-4. Colour.**
- Colours are tokens only. Neutrals lean toward the accent's hue at a chroma too low to read as colour.
- There is one accent, `brand`. It marks what waits on the reader, the lead turn, focus and selection.
- The sidebar frame is darker than the content panel in both themes.
- *Evidence:* LCH neutrals at chroma 0 to 1.5 on the accent's hue, one indigo accent for focus, selection and primary buttons, and a frame darker than the panel. Already client-architecture.md, Design system and `packages/ui/src/styles/theme.css:60-99`.
- *Check:* the existing contrast and token tests. *Enforced by:* test.

**VS-5. Status colour means one thing each**:
- amber for overdue or needs reconfirmation;
- red for vetoed or rejected;
- green for satisfied;
- neutral for open;
- quiet for blocked or not applicable;
- the accent for what waits on you.

A status is always a glyph and its word, never colour alone (WCAG 1.4.1) and never a badge. This is already client-architecture.md, Design system (`src/components/status.tsx`).
- *Check:* story. *Enforced by:* story.

**VS-6. Icons** are lucide at 16 px, one per navigation place.
- An icon-only button has a label and a tooltip with its key.
- Row icons stay hidden at rest unless they carry state. Act through keys, menus and the pane (owner doctrine, Linear's restraint).
- *Check:* review, plus axe (names). *Enforced by:* story.

**VS-7. Motion.**
- Colour, background and border changes take 150 ms ease.
- Overlays (dialog, popover, sheet, palette) take 250 ms `cubic-bezier(0.38, 0.01, 0.33, 1)`, with a 250 ms ease-in-out opacity.
- Hover on small controls takes 80 ms ease-out.
- Navigation, list changes and removed rows are not animated. A row that leaves disappears at once.
- Add the tokens `--duration-quick` (150 ms), `--duration-overlay` (250 ms) and `--ease-overlay` to `theme.css`. Durations come only from these tokens.
- *Evidence:* Linear's overlay and state timings, measured; "The row disappears in under 30 ms with no height animation".
- *Check:* a lint banning `duration-*` and `ease-*` utilities other than the token ones, and arbitrary `[transition:…]` values, in `apps/web` only. `packages/ui` keeps shadcn's components as shipped (`packages/ui/README.md`), and its toast animates at 500 ms (`packages/ui/src/components/toast.tsx:44`), so the ui package is held by review against the tokens, not the lint. *Enforced by:* lint.

**VS-8. Reduced motion means none.**
- With `prefers-reduced-motion: reduce`, no animation or transition runs. That includes infinite spinners (`animation-iteration-count: 1`) and smooth scrolling.
- *Evidence:* Linear handles reduced motion across its client. The repo gap is the quality sweep's A-13.
- *Check:* e2e under `reducedMotion: "reduce"`: `getAnimations()` is empty one frame after any overlay opens. *Enforced by:* test.

**VS-9. Empty states** are one sentence and the one action that fills the page, with at most a quiet glyph. No illustrations and no wizard.
- *Evidence:* "No unreads" with "Show all notifications", and "No matching notifications" with "Clear Filters", in Linear's Inbox.
- *Check:* story. *Enforced by:* story.

**VS-10. Loading** follows ST-5: no skeletons, delayed loaders, the previous page held. **Error states** follow FB-3. Every "Try again" works (wave 7 SC-2).
- *Check:* story. *Enforced by:* story.

---

## 10. Phone (390 px)

**PH-1.** Below 768 px:
- dialogs and popovers become sheets (CT-7);
- the palette is full screen with Cancel (already client/command-palette.md, The command palette);
- the sidebar is a drawer with a history entry of its own, so Back closes it, as Material's navigation drawer closes on Android's Back (CT-7);
- columns drop in a fixed order and never wrap.
- *Evidence:* Linear's sidebar becomes a drawer at 880 px, the date column drops at 768 px, and identifier and labels drop at 640 px.
- *Check:* e2e `phone`. *Enforced by:* test.

**PH-2.** The page's lead action is a bottom bar held in the page's flow: full width, 44 px, clearing the home indicator. It never covers the focused element (WCAG 2.4.11).
- This is already client/case-page.md, The Case page.
- The places a person goes to and from (the Inbox, My work, a list of cases or records; not search, whose own field has focus) hold the tab bar there instead: Inbox and My work with their counts, and Search, as Linear Mobile's and GitHub's. It is navigation, not a lead action, so a page with its own bottom bar (a case, a record, a draft) has no tab bar, and it steps aside while rows are selected and while the on-screen keyboard is up.
- *Check:* e2e (the focused field is not covered by the bar or a toast). *Enforced by:* test.

**PH-3.** A control a person taps with a coarse pointer, a phone's or a tablet's, is at least 44 by 44 px (`pointer-coarse:`), whatever the width (already client-architecture.md, Design system). Under a fine pointer it keeps its desktop size, at least WCAG 2.5.8's 24 px, so a laptop with a touch screen and a trackpad keeps desktop sizes. Layout and type stay keyed to the width (`max-md:`).
- What counts: every `button`, `[role=button]`, `input` (not hidden), `select`, `[role=menuitem]`, `[role=option]`, `[role=tab]`, and every link that is not inside running text. A link inside a sentence keeps WCAG 2.5.8's inline exception.
- *Check:* e2e (`boundingBox` of each of those in the phone project is at least 44 by 44, or its hit area is, through padding or a pseudo-element), and the tablet project (iPad Pro 11, landscape) for the sidebar and Close. *Enforced by:* test.

**PH-4. No gesture competes with the browser.**
- No horizontal swipe that starts within 24 px of a screen edge, because that is the back gesture.
- No pull-down handler on a list at scroll top, because that is refresh.
- Pinch zoom is never disabled: no `user-scalable=no` and no `maximum-scale`.
- Any swipe acts only past a threshold, and has a button that does the same.
- *Evidence:* a swipe that acts only past a threshold, as Linear's Inbox; the owner doctrine ("never disable pan or zoom").
- *Check:* a lint on the viewport meta, plus review. *Enforced by:* lint.

**PH-5.** Anything shown on hover has a touch path. Row "…" menus are always shown on a phone, and hover styles are guarded by `(any-hover: hover)`.
- *Evidence:* Linear guards hover styles with `(any-hover:hover) and (any-pointer:fine)`.
- *Check:* review. *Enforced by:* review.

---

## 11. Accessibility (WCAG 2.2 AA, as it maps onto the rules above)

| Id | Criterion | What it means here | Rules |
|---|---|---|---|
| AX-1 | 3.2.1 On Focus | Focus and hover never change the context or the layout. They may prefetch, colour and show overlays only | ST-1, ST-2 |
| AX-2 | 3.2.2 On Input | Choosing a value never navigates or submits anything but that value. A setting saved on change says so in its description ("Saved as you choose") | CT-1, FB-1 |
| AX-3 | 2.4.7 Focus Visible and 2.4.11 Focus Not Obscured (Minimum) | The ring is the `ring` token at 3:1 contrast or more. Toasts and bottom bars never cover the focused element | KB-4, PH-2 |
| AX-4 | 2.5.8 Target Size (Minimum) | 24 px everywhere; 44 px under a coarse pointer | PH-3 |
| AX-5 | 2.2.2 and the house rule on motion | Reduced motion means none; spinners stop | VS-8 |
| AX-6 | 4.1.3 Status Messages | "Sending", results and toasts are announced politely, once | FB-1, FB-2 |
| AX-7 | 3.3.1 and 3.3.3 Error Identification and Suggestion | Problems at the field, in sentences; a summary for long forms | IN-5 |
| AX-8 | 2.5.7 Dragging Movements | Drop has the chooser; reorder has Move up and Move down | IN-1 |
| AX-9 | 3.3.7 Redundant Entry | Never ask again for what was entered or can be read | EF-3, EF-5 |
| AX-10 | 2.1.4 Character Key Shortcuts | Single-letter keys can be turned off | KB-7 |
| AX-11 | 1.4.1 Use of Colour | Status is a glyph and a word | VS-5 |
| AX-12 | 2.2.1 Timing Adjustable | An Undo offered for 8 s is never the only way back; toasts pause on hover, focus and a background window | FB-1, NT-1 |
| AX-13 | 1.4.4 Resize Text and 1.4.10 Reflow | At 200% zoom nothing is clipped or overlaps; at 320 CSS px wide the page reflows to one column with no sideways scroll but in tables and documents | ZM-1 |
| AX-14 | 1.4.12 Text Spacing | Raised line, word and letter spacing clip nothing (no fixed heights on text) | ZM-1, I18-3 |
| AX-15 | 1.4.3 and 1.4.11 Contrast, in both themes | Text 4.5:1, controls and the focus ring 3:1, light and dark | DK-1 |
| AX-16 | 3.3.8 Accessible Authentication (Minimum) | Sign-in and access codes allow paste and password managers; no puzzle | OP-1 |
| AX-17 | 2.4.11 Focus Not Obscured, with sticky bars | Sticky headers, bottom bars and toasts never hide the focused element, at 200% zoom too | PH-2, ZM-1 |

The existing axe runs on stories and e2e keep running, wrapped in `expect(await axe(page)).toEqual([])`.

---

## 12. Against the repo's current docs

**Agrees, and stays:**
- write classes and pending state (client-architecture.md, Write paths, `PP` 4), narrowed by FB-2 for administration;
- Undo, the toast's place, length and pausing (client-architecture.md, Toasts and undo), with FB-1's narrower rule for when a toast shows;
- the key registry, the Escape ladder and the palette (client-architecture.md, Keys, row menus, and the action registry; client/command-palette.md, The command palette, `PP` 6);
- one fact stated once (client/case-page.md, The Case page);
- loading: the previous page held, the bar after 1000 ms, no outline of a page (client-architecture.md, Read path);
- the design tokens, the status glyphs and touch sizes (client-architecture.md, Design system);
- the forms rule.

The standard cites these instead of restating them.

**Superseded by this standard** (amended in the same change that landed it, 22 October):

| Where | Says now | Superseded by | Verdict |
|---|---|---|---|
| client-architecture.md at 2c38c575, line 93; `app-shell.tsx:79-118` | The sidebar folds while a document is open | ST-6, NV-3: the shell does not change | Supersede (owner, 22 October): the sidebar never folds. The code follows in the core-loop work |
| client-architecture.md at 2c38c575, lines 215 and 219 | The invite and New project forms open above the list | CT-3: a dialog | Supersede. New project has two fields, invite three or four; both are one group |
| client-architecture.md at 2c38c575, lines 42-48 | One file at a time; choosing uploads nothing; a second "Add file" press; type asked first | IN-1, EF-1, EF-5: several files, upload on choice, type applied by rule or *proposed*, a press to replace a bound document | Supersede, with the proposal and source rules of EF-5. "Add file" stays the glossary's word, not "attach" |
| client-architecture.md at 2c38c575, line 227; `calendar.tsx:77` | The calendar is prefilled from the browser but in force only after Confirm | EF-6, CP-3: apply the zone when the organization is made, show it as set with Change, and record its source | Supersede |
| client-architecture.md at 2c38c575, line 38, and `decision-panel.tsx:432` | Return asks render above the Outcomes when Return is intended by hover or focus; "Press Approve again" | ST-1, CT-2, EF-1: Return and Reject open popovers holding the asks; a press sends only when its confirmation was on screen | Supersede; the code follows in the core-loop work |
| `drafts/send.ts:71-78`, `drafts/operations.ts:129`, `version-editor.tsx:223-233` | A draft compared whole reports a change nobody made | IN-3 | Supersede |
| client-architecture.md at 2c38c575, line 143 | A wide case-list row is 36 px | VS-1: 44 px | Supersede. Linear's rows are 44 at every width |
| client-architecture.md at 2c38c575, line 409 | "The app reads at 14 px (`text-sm` on the body)" | VS-2: dense list titles 13 px from 768 px; body 14; reading text and everything on a phone 16 | Supersede in part. 14 stays the body |
| client-architecture.md, Write paths | "Administration" is a soft write | FB-2: roles, grants, retention, holds and the calendar are server-confirmed, undone by the opposite write | Supersede |
| `PP` 11, client-architecture.md, Toasts and undo | Every reversible change is said in a toast with Undo, "as Linear … say[s] one" | FB-1: a toast only when the change may not be seen; ⌘Z always works | Supersede (owner, 22 October): principle 11 and client-architecture.md, Toasts and undo are amended |
| client-architecture.md, Toasts and undo, and Keys, row menus, and the action registry | Take and Release, Undo sends the other; keys t and Shift T | FB-2 allows it as the opposite command; CP-1 and KB-3 rename it Assign to me, on I | Supersede (owner, 22 October, with the core-loop work) |
| `docs/glossary.md` | "take (a requirement from its pool)" is the UI word; "assign to myself" is banned | CP-1: "Assign to me", "Unassign me" | Supersede: the glossary row changes with the code, in the core-loop work |
| `PP` 11 | "No confirmations for reversible actions" | FB-4 adds "and never for something the person did not do", and confirms bulk acts over 15 items | Extend. Linear confirms its bulk Assign to me over 15 |
| `src/components/inline-confirm.tsx` | Confirms in place by replacing the control | FB-4 allows this only if it keeps the control's box (ST-1). Otherwise use an anchored popover | Done: every use is a `ConfirmDialog` or a layer, and the file is deleted (wave 7, inline-reveal-2) |
| `DECISIONS.md` | "A new case is a page, not a dialog" | CT-4: the form's shape decides | Amended (core-loop slice 2) |

**Not covered today, added:** press budgets (EF-2); the CLS budget (ST-4); motion tokens (VS-7); single-key shortcuts that can be turned off (KB-7); phone gestures (PH-4); the false-conflict rule (IN-3); prefill and remember with the record's limits (EF-3, EF-4); and everything in section 16.

---

## 13. Enforcement

All of it fits the repo's tools as they stand: Playwright 1.63 with Chromium only (`desktop`, `phone` as an emulated Pixel 7, and `phone-no-js`), every spec run with `reducedMotion: "reduce"` (`apps/web/playwright.config.ts`); stories run as tests by Vitest 4.1 in Chromium through `@storybook/addon-vitest`, their play functions using `storybook/test`; Biome 2.5.13 with GritQL plugins, run by `pnpm check` with `--error-on-warnings`.

### What landed with this standard

Landed with this standard (wave 7, the layers lane):
- **Helpers.** `apps/web/e2e/support/stability.ts` (`expectStill`, `expectStillOnEach`), its story version `apps/web/src/testing/stability.ts` (with `openSheet` for a phone's sheet), `apps/web/e2e/support/presses.ts` (`countPresses`, `expectPresses`), `apps/web/e2e/support/cls.ts` (`measureCls`).
- **Checks.** `apps/web/e2e/layout-stability.spec.ts`: each page action it covers opens a layer, its control and the first row below stay within 1 px, focus is in the layer, axe passes, and Escape returns focus, at 1440 and 390; New project held still on hover, focus and press; creating a project held to its press budget by pointer and by keys; four settings routes held to their layout-shift budgets per width. `apps/web/src/reveals.test.ts`: no new `InlineConfirm`, no hand-set `aria-expanded`, each against an allow-list.
- **Lints.** The plugins in `tools/biome/` and the rules in the table below, with the files that break a lint today listed in `biome.json`'s overrides.
- **Ratchets.** `tools/ratchets.ts`, run by `pnpm quality`, compares `reveals.test.ts`'s allow-lists, `biome.json`'s lists of excepted files and `apps/web/e2e/budgets.json` with origin/main's copies, and fails when one grew, unless a commit on the branch says why with `--accept-growth "<reason>"`. `tools/biome-config.test.ts` fails when a listed file no longer breaks its lint, so it comes off the list. Each CLS budget is per route and width, the shift measured on main rounded up to the next 0.005 (at least 0.005); the test fails above it, and when a measure is more than one step below it, so the number is lowered.
- **In the layers themselves** (docs/client-architecture.md, Layers, not reveals): a stray click from the press that opened a layer is dropped (`useStrayGuard`); one send at a time; a form's sheet on a phone is the visual viewport's height, with a history entry.

To do in a later phase: `e2e/effort.spec.ts` with a test per budget row (only creating a project is held today), `e2e/stability.spec.ts` with the CLS budget on the main routes and under Fast 3G, and the checks under "Also" below.

### Test helpers

**`apps/web/e2e/support/stability.ts`**
- `expectStill(page, act, options)`:
  - records `getBoundingClientRect()` of every element ST-1 counts, across the page, keyed by a stable selector path;
  - runs `act`: `locator.hover()`, `locator.focus()`, or pointer down without release (`page.mouse.move` to its centre, then `page.mouse.down()`), and releases after the measure;
  - waits two animation frames (`requestAnimationFrame` twice in `page.evaluate`). Overlays need no extra wait, since every spec runs with reduced motion;
  - for hover and focus, asserts nothing moved more than 0.5 px; for a press, allows elements wholly below the control in the same scroll container to move.
- `expectStillOnEach(page, region)` runs it for hover, focus and press on every control in a region.
- A story version in `src/testing/stability.ts` takes the same measure around `userEvent` from `storybook/test`. It catches changes made by React handlers only: synthetic events set no CSS `:hover` (ST-1).

**`apps/web/e2e/support/presses.ts`**
- `countPresses(page, task)`:
  - a script installed in the page counts `pointerdown` with the primary button, and `keydown` that is not a repeat and is a press by section 3's definition (in a text field, only Enter, Escape, Tab and chords);
  - `page.on("filechooser")` adds 2, and a drop adds 1. Playwright drops files by dispatching a `drop` event with a `DataTransfer`, which fires no `pointerdown`, so the helper that drops (`dropFiles`) adds the press itself;
  - it returns the pointer count and the key count once `task` resolves.
- `expectPresses(page, task, budget)` fails above the budget in section 3. Each budget row has a pointer test and a keyboard test (section 3, "Two paths").
- One spec, `e2e/effort.spec.ts`, holds the tests.

**`apps/web/e2e/support/cls.ts`**
- `measureCls(page, go)` adds a `PerformanceObserver({ type: "layout-shift", buffered: true })` in an init script, runs `go`, waits for the route to be ready (loaded, and nothing marked `aria-busy`), then 2 s more, and sums the entries without `hadRecentInput`. It cannot wait for network idle: the event stream stays open.
- `e2e/stability.spec.ts` asserts the budget on My work, the Inbox, a Project's cases, a case, a case with a document open, a record, settings Members, and the process editor, at 1440×900 and 390×844, under no throttling and under Fast 3G through CDP (`Network.emulateNetworkConditions`, as `e2e/slow-network.spec.ts` does).

**Also:**
- the sidebar's width is unchanged after a document opens (ST-6);
- no false conflict (IN-3), for the assistant's Draft and the process editor's draft;
- `document.getAnimations()` is empty one frame after an overlay opens (VS-8), which also needs quality finding A-13 (`animation-iteration-count: 1`);
- a sheet's submit stays in view with the viewport cut to 390×500 (CT-7), in `layout-stability.spec.ts`;
- the phone project's field font sizes are at least 16 px (VS-2), read from `getComputedStyle`;
- the zoom and reflow checks at 720×450 and 320×256 (ZM-1).

### Lints

Each built lint has fixtures in `tools/biome-config.test.ts`, run with the repo's own Biome 2.5.13. Rows marked "to do" are not built yet.

| Lint | How | Holds |
|---|---|---|
| A file input without `multiple` in `apps/web` (`<input>` or the ui package's `<Input>`, self-closing or not, `type="file"` or `type={"file"}`), except the listed single-file flows | GritQL, `file-input-multiple.grit` | IN-1 |
| `window.confirm`, `window.alert`, `window.prompt` (and on `globalThis`) | GritQL, `native-dialog.grit` | FB-4 |
| `confirm`, `alert`, `prompt` called bare, when not a local name | Biome's `noRestrictedGlobals` in `apps/*/src` | FB-4 |
| `tabIndex` greater than 0 | Already on: Biome's `a11y/noPositiveTabindex` is in the recommended preset | KB-4 |
| `duration-*`, `ease-*` and arbitrary `[transition:…]` classes other than the motion tokens, in `apps/web` | To do, once the motion tokens are in `theme.css` | VS-7 |
| `useSidebar` imported outside `components/shell/` | GritQL, `sidebar-import.grit` | ST-6 |
| A raw `dialog`, `alert-dialog`, `sheet` or `popover` imported in `apps/web` outside the shared layers (`form-dialog.tsx`, `anchored-form.tsx`, `confirm-dialog.tsx`, `layers.tsx`), `components/shell` included | GritQL, `raw-layer-import.grit` | CT-7 |
| `user-scalable` or `maximum-scale` in any string | GritQL, `viewport-zoom.grit` | PH-4 |
| `@ofrecord/ui/components/toast` imported outside `lib/toasts.ts` and `components/toaster.tsx`, `components/shell` included | GritQL, `toast-import.grit` (`say` has no error kind to lint) | FB-3 |
| "Confirm" as a control's text in `components/settings`, as text or `{"Confirm"}` | GritQL, `settings-confirm.grit`, scoped by an override's `includes` | EF-6 |
| The internal words of CP-1, from `docs/glossary.md`'s Internal words table | GritQL, `internal-words.grit`, over the literals of apps, engine, service and schemas, the table held equal by `tools/biome-config.test.ts` | CP-1 |
| A conditional `<form>` inside an element that also holds a `<table>` or list | To do, GritQL at `info` | CT-2, CT-3 |
| `onMouseEnter`, `onPointerEnter` or `onFocus` whose handler calls a `set…` function | GritQL, `hover-sets-state.grit`, an error (review S12; a read warmed on hover prefetches instead) | ST-1 |

A heuristic lint with false positives (a form beside a list it does not push) cannot be a warning: `pnpm check` runs with `--error-on-warnings`, so a warning fails the build, and a suppression comment is itself counted against the baseline by `pnpm quality`. At `info` it prints without failing and the reviewer reads it. `hover-sets-state.grit` is an error since its one false positive, a prefetch that set state, became a prefetch (review S12); `expectStill` is what holds ST-1 in the browser.

A GritQL regular expression must not capture: Biome 2.5 refuses a pattern with a capture group ("regex pattern matched 1 variables, but expected 0"), so write `(?:…)`.

### The ramp: a ratchet, not report-only

Report-only does not work in this repo's loop. GitHub CI is off, each lane runs only the specs for the pages it changed, and the full suite runs once per wave on main. A report nobody is made to read changes nothing for a wave. Use the repo's own pattern instead ("duplication and complexity only fall", CLAUDE.md):
- **Lints fail at once on new code.** Today's violations are the files `biome.json` excepts, which may only shrink: `tools/ratchets.ts` refuses a list longer than main's, and `tools/biome-config.test.ts` a listed file that no longer breaks its lint.
- **Budgets fail at once on regression.** Each press budget and each route's CLS, per width, is measured on main and its number committed (`e2e/budgets.json`). A test fails when a number rises above what is committed, or, for CLS, falls more than one step of 0.005 below it, so the number is lowered in the same commit. `tools/ratchets.ts` refuses a committed number that rose, unless a commit on the branch says why with `--accept-growth "<reason>"`.
- **Review rules bind from 22 October**: every parity review fills in the checklist in the appendix.

---

## 14. Where it lives

- **This file** is the standard. The research folder outside the repository (`~/dev/research/parity/wave-7/standard/`) keeps the citations behind each rule's evidence and the review that checked them; the repository holds no vendor code and no paths into it.
- **`CLAUDE.md`**, under Read first, holds every screen to it and makes its checklist part of every parity review.
- **`docs/product-principles.md`** points here under Surfaces. Principle 11 links to FB-1 and FB-4, and principle 4's soft-write line follows FB-2.
- **`docs/client-architecture.md`** carries the amendments section 12 lists, the section "Layers, not reveals" (the containers and their shared components), and links here for density, motion and type.
- **`docs/glossary.md`** keeps "take" until the core-loop work renames it, with the code, to "Assign to me" and "Unassign me" (CP-1).
- A change that contradicts this standard amends it in the same change, as for any spec.

---

## 15. Open measurements

These need Linear driven live. Until each is measured, the rule stands on the code and the 11 October measurements, and a live result that contradicts a rule amends it.

1. Bounding boxes of the issue page's controls and the comment composer on hover, focus and press. Does the composer grow, and in which direction?
2. CLS of Linear's issue list, issue page, project document and Inbox on reload.
3. Whether the whole issue page is a drop target, or only the editor. Presses to attach two files to an issue.
4. The create-issue and invite modals' sizes, and the property popover's anchor offset.
5. Whether settings ever ask for confirmation of a toggle.
6. Whether create-issue disables Create on an empty title, or refuses it.
7. Linear's computed animation durations under `prefers-reduced-motion`, and its focus ring's measured width on a Tab-focused button.
8. Linear web at 390 px: whether menus become sheets, its hit-target sizes, and its input font size (does iOS zoom on focus?).
9. Linear at 200% browser zoom on 1440×900: what folds and what clips.
10. How many toasts Linear stacks before the oldest goes, and whether a held stack expands on hover.

---

## 16. Further rules

Each follows the same shape. Leaders beyond Linear are cited where Linear has nothing comparable.

### Forms

**FM-1. Long forms are one page, not steps.** Sections are headings on the page, with a sticky footer holding the submit. There is no wizard and no Next (`PP` 11). Sections the person cannot yet fill say why, in place, and are not hidden. A failed submit gets a linked error summary at the top that takes focus (IN-5). The kept draft (IN-2) means leaving costs nothing.
- *Evidence:* Jira Service Management's portal and Ramp's request are pages; GOV.UK's error summary.
- *Check:* story (submit an empty long form: the summary takes focus and links to each field: `Case/Intake form` RefusedShowsSummary, `Settings/Apps` ADescribedAppRefusedReturnsToItsFields). *Enforced by:* story.

### Tables and dense lists

**TB-1. A table reads like a list and moves like one.**
- Headers stick while the body scrolls. Numbers, amounts and dates are right-aligned in tabular figures.
- A cell that is cut shows its full value in a tooltip on hover and focus, and to a screen reader.
- On a phone a list drops columns in a fixed order (PH-1). A table that must keep its columns (the records table) scrolls sideways inside its own frame, with the first column fixed; the page never scrolls sideways.
- Order, filter and grouping are in the address (NV-4). Changing the order keeps the current row current.
- A list says how many it holds and how many it shows ("50 of 312"), and loads more with Show more at the end, never by scrolling alone, so the current row and the end of the list can always be reached by keys.
- j and k, x and Shift with F10 work on every primary list (client-architecture.md, Read path).
- *Evidence:* Linear's lists; client/lists.md, The case list, Views, and My work.
- *Check:* e2e (390 px: no `document.scrollingElement.scrollWidth` above the viewport; the records table scrolls inside its frame). *Enforced by:* test.

### Search

**SR-1. Search answers as you type and never strands the person.**
- It asks a moment after the last key (the palette's rule, client/command-palette.md, The command palette). Results that arrive never move the highlight (ST-3).
- While a new search runs, the old results cannot be chosen ("Searching").
- No result says so in a sentence and offers the way forward: widen the scope, clear the filters, or search everything (Linear's "Go to advanced search", client/command-palette.md, The command palette).
- The query is in the address on the search page.
- Results from connected sources (Graph, Drive, Slack) are labelled with their source and are leads, never evidence, until someone adds them (owner doctrine, aggregator).
- *Check:* e2e (type, then type more before the answer: the first answer is never shown as the second's). *Enforced by:* test.

### Notifications and toasts

**NT-1. At most three toasts show at once.** The newest is in front; the stack spreads while hovered or focused. A fourth pushes the oldest out, and an Undo pushed out is still reachable by ⌘Z and by the item's opposite act (FB-1). One act makes one toast: a bulk act says its count in one, and an Undo says "Undone: …" in place of the toast it undid. Toasts sit above the phone's bottom bar and never cover the focused element (PH-2). F6 reaches them. Nothing but toasts floats; there are no banners (`PP` 11), except the shell's session notice (client-architecture.md, Read path).
- *Evidence:* Linear's stack; Base UI's toast `limit`, which the shared toast honours (`packages/ui/src/components/toast.tsx:47`, `data-limited`).
- *Check:* story (four toasts: three show; ⌘Z still undoes the first). *Enforced by:* story.

### Offline

**OF-1. Offline is said once, and nothing that counts is sent later.**
- One pill beside the Organization's name, and one sentence at the control just used (client-architecture.md, Write paths).
- Decisions, commands, and any soft write that changes what a case reads (a Record value) are disabled with their reason, never queued.
- Other soft writes wait in the tab's queue and say how many ("2 changes will be sent when you reconnect"). A queued write sent later carries the time it was made (`client_at`) as well as the time the server received it, so the record never shows a later act as earlier.
- Typed text is never lost (IN-2).
- *Evidence:* Linear's single pill; Slack refuses a message offline (client/case-page.md, Comments).
- *Check:* e2e (`context.setOffline(true)`: decide is disabled with its reason, a comment's text stays). *Enforced by:* test.

### Outside participants and pages with no script

**OP-1. An emailed page is one page that works with no script, and its link does nothing on GET.**
- Every act is a form `POST`. Opening the link never decides, sends or uses up anything, because mail scanners (Microsoft's Safe Links among them) open links before the person does. A one-time link is spent by the `POST`, not the `GET`.
- The case summary and the required evidence sit above the buttons (`PP` 5). The button names the act and its consequence ("Approve Budget review").
- There is no Undo and no toast. The page that answers says what was recorded, when, and how to reverse it if that is possible ("Ask Riley Requester to reopen it").
- Body text 16 px, targets 44 px, at every width down to 320 px. The page loads under its size budget and draws nothing from another origin.
- Errors use GOV.UK's pattern: "Error: " in the title, a summary at the top that the page jumps to, and the problem at the field.
- Sign-in and access codes allow paste and password managers (WCAG 3.3.8).
- *Evidence:* DocuSign's one-page signing for outside people; Brex approves from email without signing in.
- *Check:* e2e `phone-no-js` (a `GET` of the link changes nothing in the case history; the `POST` records once; a second `POST` says it was already recorded). *Enforced by:* test.

### Emails

**EM-1. A notice says what is asked, of whom, by when, in its subject and first line, and has one primary link.** Its subject names the act and the case ("Approve Case 38: Standing desks, due 24 October"). It has a plain-text part equal in content to the HTML, no content only in an image, colours from the palette's hex that read in a mail client's dark mode, and the link's expiry in a sentence. A notice never carries a button that acts on GET (OP-1).
- *Evidence:* the committed notice snapshots (`packages/service/src/notifications/templates.test.ts`, CLAUDE.md, Tests).
- *Check:* the snapshot test plus review. *Enforced by:* test.

### Printing and the Audit package

**PR-1. A case prints as a record, and the Audit package is the record of reference.**
- A print stylesheet hides the shell, toasts, and every control. It opens every disclosure, prints links' addresses and every time exact with its zone, and heads each page with the case number, title, and "Printed by Avery Admin on 22 October 2026, 16:05 EDT. Not the Audit package."
- ⌘P is never taken over. The case's actions menu offers "Audit package" beside it.
- The Audit package's own HTML already has print styles (`packages/service/src/audit-package/html.ts`); its pages are A4 and US Letter safe.
- *Evidence:* the gap: the web app has no `@media print` today (search of `apps/web` and `packages/ui`, 22 October).
- *Check:* e2e (`page.emulateMedia({ media: "print" })`: no `button` is visible, every `details` is open). *Enforced by:* test.

### Several tabs

**MT-1. Tabs agree, and each owns only its own acts.**
- A write in one tab shows in the others through the event stream, with no notice (IN-3).
- A toast and its Undo show only in the tab that made the change.
- Signing out in one tab signs out every tab. A session that ended is said once per tab (client-architecture.md, Read path).
- Two tabs deciding the same requirement: the second gets the server's 409 with what changed, at its panel (client/case-page.md, The Case page).
- *Check:* e2e with two pages in one context. *Enforced by:* test.

### States of every surface

**SS-1. Every surface that shows data has its states designed and written as stories**: loading (ST-5), empty, empty because of a filter (with Clear filters, as Linear's "No matching notifications"), error with Try again where it can help (client-architecture.md, Read path), offline (OF-1), no permission (CP-4), and partial (some rows refused). The empty and filtered-empty states are different sentences (VS-9).
- *Check:* review: each component with a list has a story per state. *Enforced by:* review.

### Dates, money and language

**I18-1. Dates and times** come only from `src/lib/format.ts`: a written month, never 10/06/2026, which an American and a European read as different days; the reader's zone, named where a time is exact; deadlines in the calendar's zone (client-architecture.md, Read path).

**I18-2. Money** is shown with its currency's code or sign and its minor units from `Intl.NumberFormat`, in tabular figures, right-aligned in tables, never rounded for display in a decision's sentence. Amounts are never stored or compared as floating point.

**I18-3. Layouts survive longer words.** The product is English only today (`lang="en"`), but a label 40% longer (German runs about a third longer than English) must not clip a button, break a row or overflow a popover. A pseudo-locale story (every string padded by 40%) runs on the shell, a case, the decision and the settings forms. Sentences are whole strings from the engine or the client's fixed sentences, never assembled from fragments.
- *Check:* story (the padded locale: no element's `scrollWidth` above its `clientWidth` among buttons and headings). *Enforced by:* story.

**I18-4. Right-to-left is not supported yet, and nothing should make it harder.** New CSS uses logical properties (`ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-` in Tailwind) rather than left and right. Icons that point the way (Back, Next) are the only ones that would mirror.
- *Check:* review. *Enforced by:* review.

### Dark mode

**DK-1. Both themes are first class, and the reader chooses: System, Light, or Dark** (owner, 24 October), in Preferences, saved on the server and kept in the browser so the first paint is already in it, with no flash; more contrast follows the system with any of them. Every story is checked by axe and the contrast test in both (`packages/ui`, CLAUDE.md, Tests). Nothing uses a colour outside the tokens. A document's pages stay as the document draws them, on a neutral frame. Shadows that do not read in dark are replaced by the border token. The emailed pages follow `prefers-color-scheme` with no script (client-architecture.md, Design system).
- *Check:* story in both themes. *Enforced by:* test.

### Zoom

**ZM-1. At 200% zoom the app works as at half the width.** 1440×900 at 200% is 720×450 CSS px: the sidebar becomes the drawer, nothing clips or overlaps, and the sticky header, the decision's bar and the toasts together take no more than a third of the height, so the focused element stays in view (WCAG 2.4.11). At 320×256 (1280×1024 at 400%) every page reflows to one column with no sideways scroll except inside tables and documents (WCAG 1.4.10). Text sizes are in `rem`, so the browser's own text-size setting is honoured. Pinch zoom is never disabled (PH-4).
- *Check:* e2e at 720×450 and 320×256 on the main routes (no sideways scroll; the focused element is not covered). *Enforced by:* test.

### The assistant

**AS-1. The assistant proposes; people decide, and its surfaces obey every rule above.**
- What it suggests is labelled a suggestion and changes nothing until used (CP-3). It never fills a field a Check or rule reads (EF-3), never picks an Outcome, never sends a decision (`PP` 4, 12).
- Its Drafts say whose they are and what they read, and sending one is a decision write like any other (`PP` 4).
- Streamed text appends below and never moves a control above it (ST-1, ST-3). The pane keeps the scroll at the end only while the person is at the end.
- Stop is always in reach while it writes, and Escape stops it.
- Its pane is opened and closed by the person only (ST-6), and its actions are registry actions with palette entries (CT-8).
- A failed run says so in the pane, in place, with Try again (FB-3).
- *Evidence:* `PP` 12; ADR 0017; client/assistant.md, The assistant.
- *Check:* story (a streaming answer: `expectStill` holds on the pane's controls). *Enforced by:* story and review.

---

## Appendix: the checklist

Copy this table into each parity review and mark every line **pass**, **fail** or **n/a**. Give a screenshot or test name for each pass, and a reason for each n/a. A fail is either fixed or written up as behind. Where a line and its rule seem to differ, the rule decides.

Do the checks at 1440×900 and 390×844, and press, hover and focus every control you changed. Static screenshots are not enough. Lines 43 to 55 apply only where the change touches what they name.

| # | Check | Rule | Result |
|---|---|---|---|
| 1 | Hovering or focusing each changed control moves nothing on the page; pressing it moves only what lies wholly below it (`expectStill`, in e2e, not only a story) | ST-1 | |
| 2 | Lines that come and go (a confirmation, an error, "Sending", a hint) keep their space, or appear below the control | ST-2 | |
| 3 | Data that arrives late or live does not push the current row or the focus | ST-3 | |
| 4 | CLS is at most 0.02 at both widths, and at or below the committed baseline (`measureCls`) | ST-4 | |
| 5 | No outline of a page. A part loading after the page holds a placeholder of the exact size of what replaces it. No loader before 350 ms in the page or 1000 ms between routes, none shown for under 500 ms | ST-5 | |
| 6 | Opening anything leaves the sidebar and panes as the person left them | ST-6 | |
| 7 | One value changes in place or in a popover on the value, with no edit mode or Save. A value that is a command or re-checks other cases shows its consequence before it is sent | CT-1 | |
| 8 | An action of one or two fields opens in a popover anchored to its control (a sheet below 768 px), never a form inserted into a list | CT-2 | |
| 9 | A create opens in the container its form's shape gives: a dialog (top at 10 to 15% of the height, focus in the first field, ⌘Enter submits, Escape returns focus to the opener), expanded, or a page; on a phone a full-height sheet with its own history entry, or the page | CT-3, CT-4 | |
| 10 | Every action is in the palette and reachable by keyboard, from the one registry | CT-8, KB-1 | |
| 11 | On a phone, popovers and menus are sheets, and with the viewport cut to 390×500 the focused field and its submit stay in view | CT-7, PH-1 | |
| 12 | The main task meets its press budget on the pointer path and on the keyboard path (`expectPresses`). Write down both counts and Linear's | EF-1, EF-2 | |
| 13 | No second press to confirm or "add" a reversible choice. A decision sends only if its confirmation was on screen at the press; otherwise "Checking…" and nothing queued | EF-1 | |
| 14 | Fields are prefilled from context, else from the last choice, but only with where a thing goes. No value a Check or rule reads is filled or remembered; read values are offered with Use, and their source is recorded | EF-3, EF-4 | |
| 15 | Nothing the system can read is asked for. A value fixed by a rule is applied; a guessed one is shown as proposed ("Quote?"); replacing a bound document takes a press | EF-5 | |
| 16 | Nothing asks the person to confirm a value they did not choose. A default the record depends on is written to history with its source | EF-6, CP-3 | |
| 17 | Files can be dropped anywhere on the owning surface, pasted, or chosen several at once, and upload at once | IN-1 | |
| 18 | Typed text survives reload, Escape and a refused send, with no Save | IN-2 | |
| 19 | This tab's own saves never show a "changed" notice; comparisons ignore bookkeeping fields | IN-3 | |
| 20 | One Submit. It is never disabled for invalid input. Validation runs on submit first, then on change; what the contract refuses shows at once with nothing sent for commit, the server's dry run merging in | IN-4, IN-5 | |
| 21 | Soft writes paint at once. A toast shows only when the change may not be seen (the item leaves, a key on a row, several rows); ⌘Z undoes either way; the toast's Undo is never the only way back | FB-1 | |
| 22 | Decisions, outside effects, and settings that change who may act or what is kept show "Sending" on their control and are never painted before the server answers. A decision has no Undo; another command's Undo is its opposite command | FB-2 | |
| 23 | Errors show at the field or control, in the server's sentence, never in a toast (except the listed cases). Every toast goes through `say` | FB-3 | |
| 24 | Each confirmation is for an act just asked for that is irreversible, has an outside effect, or changes more than 15 items; it states its consequence and focuses Cancel. A decision confirms by its consequence line, not a dialog | FB-4 | |
| 25 | Each state is said once, in one place | FB-5, CP-2 | |
| 26 | Opening from a queue keeps the queue. Back or Escape returns to the same row, focused | NV-1, NV-2 | |
| 27 | A document opens beside the decision, and the decision stays visible at 1280 and above | NV-3 | |
| 28 | The state a person would share is in the address, and a deep link restores it with focus placed | NV-4, NV-5 | |
| 29 | New keys collide with nothing in their scope, follow Linear's meaning, fire once when held, and no new single letter sends a command | KB-3, KB-5 | |
| 30 | Focus lands where the person acts, and returns to the opener. It never falls to `body` | KB-4 | |
| 31 | With "Single-key shortcuts" off, no letter key acts and every action is still reachable by the palette or a chord | KB-7 | |
| 32 | Labels name things and acts in the person's words. None of CP-1's internal words; "Assign to me", not "Take" | CP-1 | |
| 33 | What the reader can never do is absent; what they cannot do now is disabled, still focusable, with its reason | CP-4 | |
| 34 | Glossary style holds: sentence case, no em-dashes, no banned words | CP-6 | |
| 35 | Only tokens are used: rows 44 px, the named type steps (13 only for dense desktop lists; 16 for reading text and everything on a phone), 4 px spacing, one accent | VS-1 to VS-4 | |
| 36 | Status is a glyph and a word, never colour alone | VS-5 | |
| 37 | Motion uses the tokens (150 ms state, 250 ms overlays). Nothing animates on navigation | VS-7 | |
| 38 | Under reduced motion, nothing animates, spinners and placeholders included | VS-8 | |
| 39 | Each state of each changed surface is a story: loading, empty, empty by filter (with Clear filters), error with Try again where it helps, offline, no permission | VS-9, VS-10, SS-1 | |
| 40 | Phone: every counted control is at least 44 by 44, the lead action is a bottom bar that covers no focused element, no field is under 16 px, and no edge swipe or zoom lock is used | PH-2 to PH-4, VS-2 | |
| 41 | Anything shown on hover has a touch path | PH-5 | |
| 42 | axe passes, with a call that can fail: `expect(await axe(page)).toEqual([])`, in light and dark | AX, DK-1 | |
| 43 | A long form is one page with section headings, a sticky submit and a linked error summary; no steps | FM-1 | |
| 44 | Tables: sticky header, numbers right-aligned in tabular figures, cut values readable, no page-wide sideways scroll on a phone, "N of M" with Show more | TB-1 | |
| 45 | Search: an answer for an earlier query is never shown as the current one; no result offers a way forward; connected results are labelled as leads | SR-1 | |
| 46 | At most three toasts; one per act; none covers the focused element or the phone's bar | NT-1 | |
| 47 | Offline: decisions, commands and record-changing writes are disabled with their reason, never queued; queued soft writes carry when they were made | OF-1 | |
| 48 | Emailed page: works with no script; a `GET` changes nothing; one `POST` records once; 16 px text and 44 px targets down to 320 px; the answer says what was recorded and how to reverse it | OP-1 | |
| 49 | Email notice: subject and first line say what, of whom, by when; one primary link; a plain-text part; expiry stated | EM-1 | |
| 50 | Print: no controls or shell, every disclosure open, exact times with zones, a header that says it is not the Audit package | PR-1 | |
| 51 | Two tabs: a write in one shows in the other without a notice; Undo only in the tab that made it; a second decision gets the server's conflict | MT-1 | |
| 52 | Dates from `format.ts` with a written month; money with its currency and minor units; the 40% padded pseudo-locale clips no button or heading; new CSS uses logical properties | I18-1 to I18-4 | |
| 53 | At 720×450 (200% zoom) nothing clips and the focused element stays in view; at 320×256 one column with no sideways scroll | ZM-1 | |
| 54 | The assistant's suggestions are labelled and change nothing until used; it fills no field a Check or rule reads; streaming moves no control; Stop is in reach | AS-1 | |
| 55 | Side by side with the leader at the same viewport, the screen is no busier, and every difference has a reason written down | doctrine | |
