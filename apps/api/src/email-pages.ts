import { CHECK_REASON_MAX, COMMENT_MAX, MAX_NAME_LENGTH } from "@ofrecord/schemas/limits";
import { CHECK_REASON_FIELD_LABEL, checkOverrideReasonLabels } from "@ofrecord/schemas/lists";
import {
  type CaseHeading,
  commentHtml,
  fileSizeText,
  type LandingComment,
  type LandingView,
  type LinkRejection,
  linkRejectionMessages,
  type ParticipantView,
  type RejectedLinkView,
  startedSentence,
  type UsedLinkView,
} from "@ofrecord/service";
import type { Context } from "hono";
import { html, raw } from "hono/html";
import {
  header,
  heading,
  lead,
  type Markup,
  notice,
  type PageStatus,
  page,
  signOutPolicy,
} from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";

/** The views of the emailed pages and their forms; email.ts says what they are for. */

const base = (secret: string) => `/email/${secret}`;

/** A heading and the muted line under it. */
const headed = (title: string, line: string) =>
  html`<div class="flex flex-col gap-1.5">${heading(title)}<p class="text-sm text-pretty text-muted-foreground">${line}</p></div>`;

/** The Case as the page's heading: its title, then its Process, number, and who started it when. */
const caseHeading = (c: CaseHeading) => headed(c.title, startedSentence(c));

/** A section's heading under the page's. */
const subheading = (title: string) =>
  html`<h2 class="text-lg font-semibold tracking-tight">${title}</h2>`;

/** A link drawn as the design system's, 44 px tall to a thumb. */
const linkClasses =
  "flex min-h-11 w-fit items-center rounded-xs underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** A bordered group of choices with its legend. */
const fieldsetClasses = "flex flex-col gap-3 rounded-md border p-4";

/** One radio or checkbox with its label, 44 px tall. */
const choice = (type: string, name: string, value: string, on: boolean, label: string) =>
  html`<label class="flex min-h-11 items-center gap-3"><input type="${type}" name="${name}" value="${value}"${on ? html` checked` : ""} class="size-5 shrink-0 accent-primary">${label}</label>`;

/** The closing lines under a page's content. */
const footer = (lines: string[]) =>
  html`<footer class="flex flex-col gap-1 border-t pt-6 text-sm text-muted-foreground">${lines.map((l) => html`<p>${l}</p>`)}</footer>`;
const thanks = footer(["Thank you. You can close this page."]);

const alertStyles = {
  default: { classes: ui.alert, icon: ui.iconInfo, role: "" },
  destructive: { classes: ui.alertDestructive, icon: ui.iconAlert, role: "alert" },
  success: { classes: ui.alertSuccess, icon: ui.iconSuccess, role: "status" },
};

/** An alert as the design system draws one: its icon, a title that says what is so, then why. */
function alert(variant: keyof typeof alertStyles, title: string, description?: string | Markup) {
  const { classes, icon, role } = alertStyles[variant];
  return html`<div class="${classes}"${role ? html` role="${role}"` : ""}>${raw(icon)}<div data-slot="alert-title" class="${ui.alertTitle}">${title}</div>${description ? html`<div data-slot="alert-description" class="${ui.alertDescription}">${description}</div>` : ""}</div>`;
}

/** Why something was not recorded or added, above the form it concerns. */
const refusal = (title: string, sentence: string) => alert("destructive", title, sentence);

/** Why a decision needs a sign-in, and the way to sign in. */
const signInPrompt = (signIn: Pick<LandingView["signIn"], "href" | "sentence">) =>
  html`<p class="text-pretty">${signIn.sentence}</p><a href="${signIn.href}" class="${ui.button}">Sign in to decide</a>`;

function resendForm(secret: string) {
  return html`<form method="post" action="${base(secret)}/resend" class="flex flex-col gap-4">
<p class="text-pretty">If this still needs you, we can send a new link to the address we have for you.</p>
<button type="submit" class="${ui.buttonOutline}">Send me a new link</button>
</form>`;
}

/** A used link's Case: a Member's by its heading, a participant's by its title for their Party (2). */
const usedHeading = (used: NonNullable<RejectedLinkView["used"]>) =>
  "caseLine" in used
    ? used.title
      ? headed(used.title, used.caseLine)
      : heading(used.caseLine)
    : caseHeading(used.case);

/**
 * The page for a link that does not open: 404 when unknown, 410 with a resend form otherwise, or
 * 409 for a post to a used link. It names the Organization when the link names one, and for a used
 * link, its Case and the Decision it recorded (`RejectedLinkView`).
 */
export function rejectionPage(
  c: Context,
  secret: string,
  reason: LinkRejection,
  usedStatus?: 409 | 410,
  shown?: RejectedLinkView,
) {
  const title = linkRejectionMessages[reason];
  if (reason === "unknown") {
    return notice(c, 404, title, "Check that you opened the whole link from the email.");
  }
  const used = shown?.used;
  return page(
    c,
    usedStatus ?? 410,
    title,
    html`${shown ? header(shown.organization, used?.recipient) : ""}
${used ? html`${usedHeading(used)}${alert("default", title, used.decided)}` : heading(title)}
${resendForm(secret)}`,
  );
}

/** Who is signed in on this browser when the link is someone else's, and the way out. */
const signedInAsSomeoneElse = (signedInAs: string, recipient: string) =>
  html`<div class="flex flex-col gap-4"><p class="text-pretty">You are signed in as ${signedInAs}. This link is for ${recipient}.</p>
<form method="post" action="/auth/sign-out" class="flex flex-col"><button type="submit" class="${ui.buttonOutline}">Sign out</button></form></div>`;

/** The page for a decision that needs the recipient's own sign-in on this browser. */
export function signInPage(
  c: Context,
  status: PageStatus,
  view: {
    organization: string;
    recipient: string;
    signedInAs?: string;
    signIn: Pick<LandingView["signIn"], "href" | "sentence">;
  },
) {
  const title = view.signedInAs ? "Signed in as someone else" : "Sign in to decide";
  return page(
    c,
    status,
    title,
    html`${header(view.organization, view.recipient)}
${lead(
  title,
  view.signedInAs
    ? signedInAsSomeoneElse(view.signedInAs, view.recipient)
    : signInPrompt(view.signIn),
)}`,
    view.signedInAs ? { csp: signOutPolicy(c.get("signOutTarget")) } : {},
  );
}

export interface Typed {
  rationale?: string;
  /** The Condition's text typed with an Outcome that sets one (2). */
  conditionText?: string;
  refusal?: { code: string; message: string };
  /** Why the file was not added. */
  uploadRefusal?: string;
  /** What the post before this page did, as its redirect names it. */
  done?: "comment" | "file";
  /** A comment not posted: what was typed, and why. */
  comment?: { text: string; problem: string };
  /**
   * A submit the Checks held (A): the reasons given past each, by run, and the problem with any,
   * so each Check that holds it asks for its reason.
   */
  checks?: { given: GivenReason[]; problems: Record<string, string> };
  /** The asks ticked on a refused decision, as posted, and the problem with them (A). */
  asks?: { given: string[]; problem?: string };
}

/** A reason given past a held Check on the decision form, by the run it names. */
export interface GivenReason {
  runId: string;
  kind?: string;
  reason: string;
}

/** Why a field was refused, between its label and the field, which names it in `aria-describedby`. */
const fieldProblem = (id: string, problem: string | undefined) =>
  problem ? html`<p id="${id}" class="text-sm font-medium text-destructive">${problem}</p>` : "";

/** A field's attributes that point at its problem, when it has one. */
const describedBy = (id: string, problem: string | undefined, help = "") =>
  problem
    ? html` aria-describedby="${`${help} ${id}`.trim()}" aria-invalid="true"`
    : help
      ? html` aria-describedby="${help}"`
      : "";

/** The card a file is added on, posting to the link's evidence path, with Add file at its end. */
const uploadCard = (secret: string, fields: Markup) =>
  html`<form method="post" action="${base(secret)}/evidence" enctype="multipart/form-data" class="${ui.card}">
<div class="${ui.cardContent} flex flex-col gap-5 text-base">${fields}
<button type="submit" class="${ui.buttonOutline}">Add file</button>
</div>
</form>`;

type Choice = { slug: string; name: string };

/** "What is it?": the types to choose from, `chosen` selected, else a prompt when `required`. */
const typeSelect = (types: Choice[], chosen?: string, required = false, below: Markup[] = []) =>
  html`<div class="flex flex-col gap-2"><label for="upload-type" class="${ui.label}">What is it?</label>
<div class="${ui.selectWrapper}" data-size="touch"><select id="upload-type" name="document_type_slug"${required ? html` required` : ""} data-size="touch" class="${ui.select}">${required && !chosen ? html`<option value="" selected disabled>Choose one</option>` : ""}${types.map(
    (t) =>
      html`<option value="${t.slug}"${t.slug === chosen ? html` selected` : ""}>${t.name}</option>`,
  )}</select>${raw(ui.selectIcon)}</div>${below}</div>`;

/** The file to add, labelled with what it is and its limit, a refusal said at it. */
const fileField = (label: string, maxBytes: number, problem: string | undefined) =>
  html`<div class="flex flex-col gap-2"><label for="upload-file" class="${ui.label}">${label}, up to ${fileSizeText(maxBytes)}</label>
${fieldProblem("upload-error", problem)}
<input id="upload-file" type="file" name="file" required${describedBy("upload-error", problem)} data-size="touch" class="${ui.input}"></div>`;

/** Where a file is added: "File added" once one was, so the redirect lands on it, then the form. */
const uploadSection = (typed: Typed, ...parts: (Markup | string)[]) =>
  html`<div id="upload" class="flex flex-col gap-6">${typed.done === "file" ? alert("success", "File added") : ""}${parts}</div>`;

/**
 * The form to add a file the Requirement asks for, shown above the decision form. The types
 * still missing come first in the list, and the first of them is chosen; a type whose file would
 * be a new version of a document already added says so under the list. A name is asked for only
 * when some type makes a new document. A refused file says why at the file.
 */
function uploadForm(secret: string, view: LandingView, typed: Typed) {
  const { upload } = view;
  const problem = typed.uploadRefusal;
  // Nothing more can be added now, but the reason the last file was not still shows.
  if (!upload.allowed) return problem ? refusal("Not added", problem) : "";
  const replaces = upload.accepts.map((t) =>
    t.replaces
      ? html`<p class="text-sm text-pretty text-muted-foreground">${t.replaces.sentence}</p>`
      : html``,
  );
  return uploadCard(
    secret,
    html`${upload.stillNeeded ? html`<p class="text-pretty">${upload.stillNeeded}</p>` : ""}
${typeSelect(upload.accepts, upload.accepts[0]?.slug, false, replaces)}
${fileField("File", upload.maxBytes, problem)}
${
  upload.accepts.some((t) => !t.replaces)
    ? html`<div class="flex flex-col gap-2"><label for="upload-name" class="${ui.label}">Name</label>
<p id="upload-name-help" class="text-sm text-muted-foreground">Leave it empty to use the file's name.</p>
<input id="upload-name" type="text" name="name" maxlength="${MAX_NAME_LENGTH}" aria-describedby="upload-name-help" data-size="touch" class="${ui.input}"></div>`
    : ""
}`,
  );
}

/**
 * A comment on the case, top-level, in markdown as typed (DECISIONS.md, the emailed comment form).
 * One not posted comes back in the field with why above it.
 */
function commentForm(secret: string, view: LandingView, typed: Typed) {
  if (!view.mayComment) return "";
  const problem = typed.comment?.problem;
  return html`<form method="post" action="${base(secret)}/comment#comment" id="comment" class="flex flex-col gap-3 border-t pt-6">
${typed.done === "comment" ? alert("success", "Comment posted") : ""}
<label for="comment-body" class="${ui.label}">Comment</label>
${fieldProblem("comment-error", problem)}
<textarea id="comment-body" name="body" rows="4" maxlength="${COMMENT_MAX}"${describedBy("comment-error", problem)} class="${ui.textarea}">${typed.comment?.text ?? ""}</textarea>
<button type="submit" class="${ui.buttonOutline}">Comment</button>
</form>`;
}

/**
 * A submission's Checks above its buttons (A; docs/assisted-submission.md, Where Checks run): the
 * summary and each run's sentence; once a post was held, each Check that holds it as a group with
 * the engine's prompt, its three reasons, and a field for more, the problem beside the field; a
 * Return's ask is named by its sentence.
 * Nothing is `required`, so Return and Reject still post; the server decides.
 */
function checksList(view: LandingView, typed: Typed) {
  const { checks } = view;
  if (!checks) return "";
  const asked = typed.checks;
  const item = ({ run, held }: NonNullable<LandingView["checks"]>["items"][number]) => {
    const sentence = held?.sentence ?? run.requester_sentence;
    if (!asked || !held) return sentence ? html`<li>${sentence}</li>` : "";
    const id = held.check_run_id;
    const given = asked.given.find((g) => g.runId === id);
    const problem = asked.problems[id];
    const field = `check-reason-${id}`;
    return html`<li><fieldset class="${fieldsetClasses}">
<legend class="px-1 font-medium">${held.ask_id ? held.sentence : held.check_name}</legend>
${held.ask_id ? "" : html`<p class="text-pretty">${held.sentence}</p>`}${held.prompt ? html`<p class="text-sm text-pretty text-muted-foreground">${held.prompt}</p>` : ""}
<div class="flex flex-col">${Object.entries(checkOverrideReasonLabels).map(([kind, label]) =>
      choice("radio", `reason_kind_${id}`, kind, given?.kind === kind, label),
    )}</div>
<div class="flex flex-col gap-2"><label for="${field}" class="${ui.label}">${CHECK_REASON_FIELD_LABEL}</label>
${fieldProblem(`${field}-error`, problem)}
<textarea id="${field}" name="reason_${id}" rows="2" maxlength="${CHECK_REASON_MAX}"${describedBy(`${field}-error`, problem)} class="${ui.textarea}">${given?.reason ?? ""}</textarea></div>
</fieldset></li>`;
  };
  return html`<section class="flex flex-col gap-3"><p class="text-pretty">${checks.summary}</p>
<ul class="flex flex-col gap-3">${checks.items.map(item)}</ul></section>`;
}

/**
 * What must be true before the decision completes the Requirement, at the top of the form, as the
 * web app lists it above its decision (GitHub's merge box): the engine's lines, each after a mark
 * that says whether it holds, the met ones muted. Static, so it needs no script.
 */
function conditionsList(view: LandingView) {
  // A submission's form lists its Checks' runs under it, the same sentence with its reasons, so
  // the Checks' line is not said twice.
  const lines = view.requirement.checklist.filter((l) => !(view.checks && l.kind === "checks"));
  if (!lines.length) return "";
  const summary = view.requirement.checklistSummary;
  return html`${summary ? html`<p id="conditions-summary" class="font-medium text-pretty">${summary}</p>` : ""}<ul aria-label="Before you decide"${summary ? html` aria-describedby="conditions-summary"` : ""} class="flex flex-col gap-2">${lines.map(
    (l) => {
      const { icon, said } = markOf(l);
      return html`<li class="flex gap-3">${raw(icon)}<p class="${l.met ? "text-pretty text-muted-foreground" : "text-pretty"}"><span class="sr-only">${said}: </span>${l.sentence}</p></li>`;
    },
  )}</ul>`;
}

/**
 * A line's mark and the word a screen reader hears before it, as the web app marks them: met; a
 * deadline passed and a check's concern, each a warning in the warning colour; a check still
 * running; anything else not yet met.
 */
function markOf(l: LandingView["requirement"]["checklist"][number]) {
  if (l.met) return { icon: ui.iconChecked, said: "Met" };
  if (l.kind === "deadline") return { icon: ui.iconOverdueMark, said: "Overdue" };
  if (l.running) return { icon: ui.iconRunning, said: "Running" };
  if (l.kind === "checks") return { icon: ui.iconConcern, said: "Concern" };
  return { icon: ui.iconPending, said: "Not yet" };
}

/**
 * What a Return asks the requester to fix, named by hand (A; docs/assisted-submission.md, Return
 * asks): a checkbox per candidate, labelled by its sentence, each posting what it is about and the
 * Outcomes it belongs to; the server keeps a tick for one of those and drops it for any other. No
 * script, so the group stands whichever button is pressed. A refusal shows between the legend and
 * the boxes.
 */
function asksFieldset(view: LandingView, typed: Typed) {
  if (!view.asks) return "";
  const problem = typed.asks?.problem;
  const given = new Set(typed.asks?.given ?? []);
  return html`<fieldset class="${fieldsetClasses}" aria-describedby="${`asks-help${problem ? " asks-error" : ""}`}">
<legend class="px-1 font-medium">Asks</legend>
<p id="asks-help" class="text-sm text-muted-foreground">Tick what the requester must fix if you send this back.</p>
${fieldProblem("asks-error", problem)}
<div class="flex flex-col">${view.asks.candidates.map((c) => {
    const value = JSON.stringify({ about: c.about, outcomes: c.outcomes });
    return choice("checkbox", "asks", value, given.has(value), c.text);
  })}</div>
</fieldset>`;
}

/** An Outcome's button, posting its name: the satisfying one in the brand colour, a rejection or veto destructive. */
const outcomeButton = (o: { name: string; effect: string }) =>
  html`<button type="submit" name="outcome" value="${o.name}" class="${o.effect === "satisfies" ? ui.button : o.effect === "rejects" || o.effect === "vetoes" ? ui.buttonDestructive : ui.buttonOutline}">${o.name}</button>`;

/**
 * The decision's form, posting to the link's decide path and opening at `#decision` when refused,
 * with the Evidence it cites. Enter in a field submits the form by its first button, which, by the
 * dialog method, posts nothing.
 */
const decisionShell = (secret: string, evidence: { id: string }[], inner: Markup) =>
  html`<form method="post" action="${base(secret)}/decide#decision" id="decision" class="flex flex-col gap-3">
<button type="submit" formmethod="dialog" hidden></button>
${evidence.map((e) => html`<input type="hidden" name="evidence_id" value="${e.id}">`)}
${inner}
</form>`;

/** The decision's reason, `label`led, its help under the label and a missing one said between. */
function reasonField(label: string, help: string, typed: Typed) {
  const missing = typed.refusal?.code === "rationale-required" ? typed.refusal.message : undefined;
  return html`<div class="flex flex-col gap-2"><label for="reason" class="${ui.label}">${label}</label>
<p id="reason-help" class="text-sm text-muted-foreground">${help}</p>
${fieldProblem("reason-error", missing)}
<textarea id="reason" name="rationale" rows="3"${describedBy("reason-error", missing, "reason-help")} class="${ui.textarea}">${typed.rationale ?? ""}</textarea></div>`;
}

/** A refusal said nowhere else, above the form it concerns: "Not recorded" and why. */
function notRecorded(typed: Typed, saidAtField: (code: string) => boolean, more?: string) {
  const code = typed.refusal?.code ?? "";
  const said = [saidAtField(code) ? undefined : typed.refusal?.message, more].filter(Boolean);
  return said.length ? refusal("Not recorded", said.join(" ")) : "";
}

/**
 * The decision (DECISIONS.md, the emailed decision page): one form whose buttons each post their
 * Outcome's name, so the choice arrives with the reason and needs no script. The buttons sit in a
 * bar held at the foot of the screen (`decisionBar`), as DocuSign keeps Finish in view, and post
 * the form by its id; the form holds the conditions, the reason, and the asks. The field is not
 * `required`, since an approval needs none; the server refuses a missing one in the engine's words,
 * shown between the field's label and the field, and the page opens at the form with the text kept.
 */
function decisionForm(secret: string, view: LandingView, typed: Typed) {
  // The field posts with every button, so it says the hint of each Outcome that sets a condition (2).
  const hints = [...new Set(view.outcomes.flatMap((o) => o.conditionHint ?? []))];
  const reason = html`${reasonField("Reason", view.reasonHelp, typed)}${hints.length ? conditionField(hints.join(" "), typed) : ""}`;
  return decisionShell(
    secret,
    view.evidence,
    html`${conditionsList(view)}
${checksList(view, typed)}
${reason}${asksFieldset(view, typed)}`,
  );
}

/**
 * The Outcomes' buttons, held at the foot of the screen however far the page is read, as DocuSign
 * keeps Finish in its bar: CSS alone (`position: sticky`), so it needs no script, at the end of the
 * page so it rests above the footer once the page is read to its end. Each posts the decision form
 * by its id; the satisfying Outcome leads, then the others, a rejection or veto in the destructive
 * colour. A group named for what it does, so a screen reader finds it as one place.
 */
function decisionBar(view: LandingView) {
  const ordered = [
    ...view.outcomes.filter((o) => o.effect === "satisfies"),
    ...view.outcomes.filter((o) => o.effect !== "satisfies"),
  ];
  const classes = (o: LandingView["outcomes"][number]) =>
    o.effect === "satisfies"
      ? ui.button
      : o.effect === "rejects" || o.effect === "vetoes"
        ? ui.buttonDestructive
        : ui.buttonOutline;
  return html`<div role="group" aria-label="Decide" class="sticky bottom-0 z-10 -mx-5 flex flex-wrap gap-3 border-t bg-background px-5 py-3">${ordered.map(
    (o) =>
      html`<button type="submit" form="decision" name="outcome" value="${o.name}" class="${classes(o)} flex-auto">${o.name}</button>`,
  )}</div>`;
}

/** Whether the page shows the decision form, and so its bar. */
const decides = (view: LandingView, signedInAs?: string) =>
  !signedInAs &&
  !(view.signIn.required && !view.signIn.satisfied) &&
  !view.cannotDecide &&
  view.outcomes.length > 0;

/** Whether a refusal is about the Condition's text, which is said at its field (2). */
const atCondition = (code?: string) =>
  code === "condition-required" || code === "condition-unexpected";

/**
 * The Condition's text for an Outcome that sets one (2): one line, the author's hint under the
 * label, and a refusal of the text said between the two, as a missing reason is.
 */
function conditionField(hint: string, typed: Typed) {
  const missing = atCondition(typed.refusal?.code) ? typed.refusal?.message : undefined;
  return html`<div class="flex flex-col gap-2"><label for="condition" class="${ui.label}">Condition</label>
<p id="condition-help" class="text-sm text-muted-foreground">${hint}</p>
${fieldProblem("condition-error", missing)}
<input id="condition" type="text" name="condition_text" maxlength="200" value="${typed.conditionText ?? ""}"${describedBy("condition-error", missing, "condition-help")} data-size="touch" class="${ui.input}"></div>`;
}

/** What the person can do here: the decision form, or why not. */
function actions(secret: string, view: LandingView, typed: Typed, signedInAs?: string) {
  if (signedInAs) return signedInAsSomeoneElse(signedInAs, view.recipient.name);
  if (view.signIn.required && !view.signIn.satisfied)
    return html`<div class="flex flex-col gap-4">${signInPrompt(view.signIn)}</div>`;
  // A refusal of the asks shows above the form when the page has no group to show it at.
  const refused = notRecorded(
    typed,
    (code) => code === "rationale-required" || atCondition(code),
    view.asks ? undefined : typed.asks?.problem,
  );
  const decide =
    view.cannotDecide || view.outcomes.length === 0
      ? alert("default", "You cannot decide now", view.cannotDecide)
      : html`${refused}${decisionForm(secret, view, typed)}`;
  return uploadSection(
    typed,
    uploadForm(secret, view, typed),
    decide,
    commentForm(secret, view, typed),
  );
}

/** A deadline, the engine's sentence; once passed, with the clock, in amber. */
const dueLine = (r: { due?: string; overdue: boolean }) =>
  r.due
    ? r.overdue
      ? html`<p class="flex items-center gap-2 text-warning">${raw(ui.iconOverdue)}${r.due}</p>`
      : html`<p>${r.due}</p>`
    : "";

/** The facts as a list of labels and values, divided. */
const facts = (items: { label: string; value: string }[]) =>
  items.length
    ? html`<dl class="divide-y border-t">${items.map((f) => html`<div class="flex flex-col gap-0.5 py-3"><dt class="text-sm text-muted-foreground">${f.label}</dt><dd class="wrap-anywhere">${f.value}</dd></div>`)}</dl>`
    : "";

/**
 * What the Requirement still needs of this person: its name, who it waits on and when it is due,
 * what is missing, then, quietly, why this person may act and why the Requirement applies.
 */
function asked(view: LandingView) {
  const r = view.requirement;
  return html`<section class="flex flex-col gap-3">
${subheading(r.name)}
${r.explanation ? html`<p class="text-pretty">${r.explanation}</p>` : ""}
${dueLine(r)}
${
  r.missing.length
    ? html`<div class="flex flex-col gap-1"><p>Still needed:</p><ul class="list-disc space-y-1 pl-5">${r.missing.map((m) => html`<li>${m}</li>`)}</ul></div>`
    : ""
}
<p class="text-sm text-pretty text-muted-foreground">${[view.recipient.whyYouMayAct, r.whyRequired].filter(Boolean).join(" ")}</p>
</section>`;
}

/**
 * The Evidence to look at, grouped by the Requirement each item was bound toward, those bound
 * toward none first. The intake Form response is left out, since its answers are the facts above.
 */
function evidence(secret: string, view: LandingView) {
  const shown = view.evidence.filter((e) => !e.inFacts);
  const groups: { toward?: string; items: typeof shown }[] = [];
  for (const e of shown) {
    const last = groups.at(-1);
    if (last && last.toward === e.towardName) last.items.push(e);
    else groups.push({ ...(e.towardName ? { toward: e.towardName } : {}), items: [e] });
  }
  return html`<section class="flex flex-col gap-3">
${subheading("Evidence")}
${
  shown.length
    ? groups.map(
        (g) =>
          html`<div class="flex flex-col gap-2">${g.toward ? html`<h3 class="text-sm text-muted-foreground">${g.toward}</h3>` : ""}<ul class="flex flex-col gap-1">${g.items.map((e) => fileItem(secret, e))}</ul></div>`,
      )
    : html`<p class="text-muted-foreground">Nothing has been added to this case yet.</p>`
}
</section>`;
}

/**
 * The case's discussion, read only: the latest threads, oldest first, each comment's author and
 * time, then its markdown rendered, or that it was deleted; replies under their comment.
 */
function comments(view: LandingView) {
  if (!view.comments.length) return "";
  const item = (c: LandingComment): Markup =>
    html`<li class="flex flex-col gap-1"><p class="flex flex-wrap items-baseline gap-x-2 text-sm"><span class="font-medium">${c.author}</span><span class="text-muted-foreground">${c.at}</span></p>${
      c.body === null
        ? html`<p class="text-muted-foreground">${c.deletedBy ? `Deleted by ${c.deletedBy}` : "Deleted"}</p>`
        : html`<div class="${ui.comment.body}">${raw(commentHtml(c.body, { names: view.names, classes: ui.comment }))}</div>`
    }${c.replies.length ? html`<ul class="mt-3 ml-6 flex flex-col gap-4 border-l pl-4">${c.replies.map(item)}</ul>` : ""}</li>`;
  return html`<section class="flex flex-col gap-3">
${subheading("Comments")}
${view.earlierText ? html`<p class="text-sm text-muted-foreground">${view.earlierText}</p>` : ""}
<ul class="flex flex-col gap-5">${view.comments.map(item)}</ul>
</section>`;
}

export function landingPage(
  c: Context,
  status: PageStatus,
  secret: string,
  view: LandingView,
  typed: Typed = {},
  signedInName?: string,
) {
  const other =
    view.signIn.required && !view.signIn.satisfied
      ? (view.signIn.wrongActorName ?? signedInName)
      : undefined;
  return page(
    c,
    status,
    view.case.title,
    html`${header(view.organization.name, view.recipient.name)}
${caseHeading(view.case)}
${view.case.ended ? alert("default", view.case.ended) : ""}
${asked(view)}
${facts(view.case.facts)}
${evidence(secret, view)}
${comments(view)}
${actions(secret, view, typed, other)}
${decides(view, other) ? decisionBar(view) : ""}
${footer([view.link.life, `Not ${view.recipient.name}? Close this page.`])}`,
    other ? { csp: signOutPolicy(c.get("signOutTarget")) } : {},
  );
}

/**
 * The page after a decision, laid out as the page before it: whose it is and the Case, the
 * Decision in the engine's words addressed to the person, what happens next, the reason given,
 * and the facts the decision was made on (`UsedLinkView`).
 */
export function decidedPage(
  c: Context,
  view: UsedLinkView & { organization: string; decided: string },
) {
  const { next } = view;
  return page(
    c,
    200,
    view.case.title,
    html`${header(view.organization, view.recipient)}
${caseHeading(view.case)}
${alert("success", "Decision recorded", view.decided)}
${
  next.ended || next.open.length
    ? html`<section class="flex flex-col gap-3">${subheading("What happens next")}${
        next.ended
          ? html`<p class="text-pretty">${next.ended}</p>`
          : html`<dl class="flex flex-col gap-3">${next.open.map((r) => html`<div class="flex flex-col gap-0.5"><dt class="font-medium">${r.name}</dt><dd class="text-pretty text-muted-foreground">${r.explanation}</dd></div>`)}</dl>`
      }</section>`
    : ""
}
${
  view.reason
    ? html`<dl class="flex flex-col gap-0.5"><dt class="text-sm text-muted-foreground">Reason</dt><dd class="text-pretty wrap-anywhere whitespace-pre-line">${view.reason}</dd></dl>`
    : ""
}
${facts(view.facts)}
${thanks}`,
  );
}

/** The Return in force: who sent it back and why, then each thing it asks, in their words. */
function returnedTo(view: ParticipantView) {
  const r = view.returned;
  if (!r || (!r.reason && !r.asks.length)) return "";
  return html`<section class="flex flex-col gap-2">${r.lead ? html`<p class="text-pretty">${r.lead}</p>` : ""}
${r.reason ? html`<p class="text-pretty wrap-anywhere whitespace-pre-line">${r.reason}</p>` : ""}
${r.asks.length ? html`<ul class="list-disc space-y-1 pl-5">${r.asks.map((a) => html`<li class="wrap-anywhere">${a.text}</li>`)}</ul>` : ""}</section>`;
}

type Item = { id: string; label: string; downloadable: boolean; file?: string | null };

/** An Evidence item: its name, a link when it may be downloaded, then its file, version, when, and who added it. */
const fileItem = (secret: string, e: Item & Partial<ParticipantView["evidence"][number]>) =>
  html`<li class="flex flex-col gap-0.5 wrap-anywhere">${
    e.downloadable
      ? html`<a href="${base(secret)}/evidence/${e.id}" class="${linkClasses}">${e.label}</a>`
      : html`<span>${e.label}</span>`
  }<p class="flex flex-wrap gap-x-3 text-sm text-muted-foreground empty:hidden">${[e.file, e.version, e.when, e.added].flatMap((x) => (x ? [html`<span>${x}</span>`] : []))}</p></li>`;

/**
 * What is asked for, as a checklist of the document types, each ticked on the next render once a
 * current file of it is here, with the files under it; the server ticks it, so the page needs no
 * script.
 */
function neededList(secret: string, view: ParticipantView) {
  if (!view.needed.length) return "";
  const files = (slug: string | null) => view.evidence.filter((e) => e.typeSlug === slug);
  return html`<section class="flex flex-col gap-3">${subheading("Asked for")}
<ul class="flex flex-col gap-4">${view.needed.map(
    (t) =>
      html`<li class="flex gap-3">${raw(t.missing ? ui.iconUnchecked : ui.iconChecked)}<div class="flex min-w-0 flex-1 flex-col gap-1"><p class="font-medium">${t.name}<span class="sr-only">${t.missing ? ", still needed" : ", added"}</span></p>${
        files(t.slug).length
          ? html`<ul class="flex flex-col gap-1">${files(t.slug).map((e) => fileItem(secret, e))}</ul>`
          : ""
      }</div></li>`,
  )}</ul></section>`;
}

/**
 * The form to add a file, without a name: the type is asked only when more than one is still
 * missing, or none is and several are asked for, chosen only when a Return asks for it again, else
 * it is the one there is, sent as it is. Once nothing is missing it is folded under the checklist,
 * open again to say why a file was not added, which shows at the file.
 */
function participantUpload(secret: string, view: ParticipantView, typed: Typed) {
  const { upload } = view;
  const problem = typed.uploadRefusal;
  if (!upload.allowed || !upload.accepts.length)
    return problem ? refusal("Not added", problem) : "";
  const missing = upload.accepts.filter((t) => t.missing);
  const choices = missing.length ? missing : upload.accepts;
  const [first] = choices;
  const several = choices.length > 1;
  const form = uploadCard(
    secret,
    html`${several ? typeSelect(choices, upload.chosen, true) : html`<input type="hidden" name="document_type_slug" value="${first?.slug ?? ""}">`}
${fileField(several ? "File" : (first?.name ?? "File"), upload.maxBytes, problem)}`,
  );
  if (missing.length) return form;
  return html`<details${problem ? html` open` : ""}><summary class="${linkClasses} cursor-pointer">Add or replace a file</summary>
<div class="mt-3">${form}</div></details>`;
}

/**
 * The decision as the participant sees it: once nothing is missing the line that says so, then
 * the satisfying Outcome's button, then their optional note, which posts with it, and any other
 * Outcome; a refusal of the note shows at it, any other above the form.
 */
function participantDecision(secret: string, view: ParticipantView, typed: Typed) {
  if (!view.outcomes.length) return "";
  return html`${notRecorded(typed, (code) => code === "rationale-required")}${decisionShell(
    secret,
    view.evidence,
    html`${view.ready ? html`<p class="text-pretty">${view.ready}</p>` : ""}
${view.outcomes.filter((o) => o.effect === "satisfies").map(outcomeButton)}
<div class="mt-3">${reasonField("Note", view.noteHelp, typed)}</div>
${view.outcomes.filter((o) => o.effect !== "satisfies").map(outcomeButton)}`,
  )}`;
}

/**
 * An External Participant's page (2; docs/api-surface.md, Emailed pages; `ParticipantView`): who
 * it is for with the way out, the ask as its heading over the Case, a Return's reason and asks, the
 * hint and deadline, what is still needed with their files, the upload form, the decision with its
 * note, and who added them with the link's life. Nothing else, and no Member's name but the
 * inviter's and the returner's, whoever is signed in on this browser.
 */
export function participantPage(
  c: Context,
  status: PageStatus,
  secret: string,
  view: ParticipantView,
  typed: Typed = {},
) {
  const r = view.requirement;
  return page(
    c,
    status,
    r.name,
    html`${header(view.organization.name, view.recipient.name, true)}
${headed(view.ask, view.caseLine)}
${returnedTo(view)}
${r.hint ? html`<p class="text-pretty">${r.hint}</p>` : ""}
${dueLine(r)}
${neededList(secret, view)}
${uploadSection(typed, participantUpload(secret, view, typed), participantDecision(secret, view, typed))}
${footer([view.addedYou, view.link.life])}`,
  );
}

/** The page after a participant acts: `done`, the files it sent, and what happens next. */
export function participantDonePage(c: Context, view: ParticipantView) {
  const title = view.done;
  return page(
    c,
    200,
    title,
    html`${header(view.organization.name, view.recipient.name, true)}
${headed(title, view.caseLine)}
${view.evidence.length ? html`<ul class="flex flex-col gap-1">${view.evidence.map((e) => html`<li class="wrap-anywhere">${e.label}</li>`)}</ul>` : ""}
<p class="text-pretty">${view.next}</p>
${thanks}`,
  );
}
