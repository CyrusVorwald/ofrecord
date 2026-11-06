import { randomUUID } from "node:crypto";
import {
  accessCode,
  cantDo,
  conditionsMet,
  count,
  isSatisfying,
  participantPage as pageWords,
  stepAside,
} from "@ofrecord/engine";
import type { OutcomeEffect } from "@ofrecord/schemas";
import { NAMED_MAX } from "@ofrecord/schemas/inputs";
import { CHECK_REASON_MAX, COMMENT_MAX, NAME_LENGTH_MAX } from "@ofrecord/schemas/limits";
import { CHECK_REASON_FIELD_LABEL, checkOverrideReasonLabels } from "@ofrecord/schemas/lists";
import {
  type AccessGate,
  type Blocked,
  type CaseHeading,
  type ClosedAsk,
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
  describedBy,
  fieldProblem,
  header,
  heading,
  lead,
  type Markup,
  notice,
  type PageProblem,
  type PageStatus,
  page,
  signOutPolicy,
  textLink,
  titleOf,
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

/** A bordered group of choices with its legend. */
const fieldsetClasses = "flex flex-col gap-3 rounded-md border p-4";

/** One radio or checkbox with its label, 44 px tall. */
const choice = (
  type: string,
  name: string,
  value: string,
  on: boolean,
  label: string,
  id?: string,
) =>
  html`<label class="flex min-h-11 items-center gap-3"><input type="${type}" name="${name}" value="${value}"${on ? html` checked` : ""}${id ? html` id="${id}"` : ""} class="size-5 shrink-0 accent-primary">${label}</label>`;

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

/**
 * GOV.UK's error summary (design-system.service.gov.uk/components/error-summary; owner, 24
 * October), drawn as the destructive alert: at the top of a refused form, "There is a problem",
 * each problem in the field's own words and a link to its field, so a reader with no script, whom
 * the form's action brings back to the form, lands on the list and reaches each field from it.
 */
const errorSummary = (problems: readonly PageProblem[]) =>
  problems.length
    ? html`<div id="problems" role="alert" tabindex="-1" aria-labelledby="problems-title" class="${ui.alertDestructive}">${raw(ui.iconAlert)}<h2 id="problems-title" data-slot="alert-title" class="${ui.alertTitle}">There is a problem</h2><div data-slot="alert-description" class="${ui.alertDescription}"><ul class="flex flex-col">${problems.map((p) => html`<li>${p.field ? html`<a href="#${p.field}" class="${textLink}">${p.text}</a>` : p.text}</li>`)}</ul></div></div>`
    : // Where the form's action lands when no field has a problem: the form's own top.
      html`<span id="problems"></span>`;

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

/** The heading of a page that names the Decision a person's link recorded. */
const RECORDED = "Your decision was recorded";

/** The reason given with a Decision, under its label; nothing when none was given. */
const reasonGiven = (reason: string | undefined) =>
  reason
    ? html`<dl class="flex flex-col gap-0.5"><dt class="text-sm text-muted-foreground">Reason</dt><dd class="text-pretty wrap-anywhere whitespace-pre-line">${reason}</dd></dl>`
    : "";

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
  closed?: ClosedAsk,
) {
  const title = linkRejectionMessages[reason];
  if (reason === "unknown") {
    return notice(c, 404, title, "Check that you opened the whole link from the email.");
  }
  // An ask that closed needs no new link: the page says so and offers the case through sign-in,
  // naming no one, since whoever holds the link may not be its recipient (wave 7, D-17).
  if (closed) {
    // Back to this link once signed in, which opens the case for its recipient: the page names no
    // address and no case to whoever holds the link.
    const params = new URLSearchParams({
      organization: closed.organizationSlug,
      return_to: base(secret),
    });
    return page(
      c,
      410,
      title,
      html`${shown ? header(shown.organization) : ""}
${heading(title)}
<p class="text-pretty">What this link asked for is no longer open. Nothing waits on you here.</p>
<a href="/auth/sign-in?${params.toString()}" class="${ui.buttonOutline}">Sign in to see the case</a>`,
    );
  }
  const used = shown?.used;
  // A participant's used link says what they sent and where it stands (wave 7, outside O21, O22).
  if (shown && used && "caseLine" in used)
    return participantUsed(c, secret, title, shown, used, usedStatus);
  // A Member's link that recorded their Decision leads with it, as the page after a decision does,
  // whichever press or visit lands here (quality api D-1); used for nothing nameable, it says so.
  if (shown && used?.decided && "case" in used)
    return page(
      c,
      usedStatus ?? 410,
      RECORDED,
      html`${header(shown.organization, used.recipient)}
${usedHeading(used)}
${alert("success", RECORDED, used.decided)}
${reasonGiven(used.reason)}
${thanks}`,
    );
  return page(
    c,
    usedStatus ?? 410,
    title,
    html`${shown ? header(shown.organization, used?.recipient) : ""}
${used ? html`${usedHeading(used)}${alert("default", title, used.decided)}` : heading(title)}
${resendForm(secret)}`,
  );
}

/**
 * A participant's used link (wave 7, outside O21, O22): what they sent and where it stands, a new
 * link offered only when it needs them again; behind an access code, only that it was used, with a
 * new link to the address alone (review S4).
 */
function participantUsed(
  c: Context,
  secret: string,
  title: string,
  shown: RejectedLinkView,
  used: Extract<NonNullable<RejectedLinkView["used"]>, { caseLine: string }>,
  usedStatus: 409 | 410 | undefined,
) {
  if (used.held)
    return page(
      c,
      usedStatus ?? 410,
      title,
      html`${header(shown.organization, used.recipient, true)}
${heading(title)}
${resendForm(secret)}`,
    );
  return page(
    c,
    usedStatus ?? 410,
    title,
    html`${header(shown.organization, used.recipient, true)}
${usedHeading(used)}
${alert("default", used.decided ?? title, used.standing)}
${used.files.length ? html`<ul class="flex flex-col gap-1">${used.files.map((f) => html`<li class="wrap-anywhere">${f}</li>`)}</ul>` : ""}
${used.again ? resendForm(secret) : thanks}`,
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
  /**
   * What a decision refused for a file missing asks ("Add the quote."), said at the page's file
   * field where it has one, else under the decision's own "Not recorded" (clarity review, 11).
   */
  missingAsk?: string;
  /** What the post before this page did, as its redirect names it. */
  done?: "comment" | "file" | "cant" | "aside";
  /** A comment not posted: what was typed, and why. */
  comment?: { text: string; problem: string };
  /** "I can't do this" not sent: the reason typed, and why. */
  cant?: { text: string; problem: string };
  /**
   * A submit the Checks held (A): the reasons given past each, by run, and the problem with any,
   * so each Check that holds it asks for its reason.
   */
  checks?: { given: GivenReason[]; problems: Record<string, string> };
  /** The asks ticked on a refused decision, as posted, and the problem with them (A). */
  asks?: { given: string[]; problem?: string };
  /** A file chosen with an Outcome that takes none, so it was not added. */
  fileNotAdded?: boolean;
  /**
   * A press of `outcome` the service held until the person confirms the checks' concerns, `seen`
   * the check runs shown, space-separated, which the confirmation posts back.
   */
  confirm?: { outcome: string; seen: string };
}

/** Why a file chosen with a press held for its confirmation is not there: nothing was recorded. */
export const CHOOSE_AGAIN = "Choose the file again. Nothing was recorded.";

/**
 * The checks' concerns, said again with the one press that decides anyway, at the top of the form
 * a held press came back to: "Approve with 3 concerns?", each concern with how often reviewers
 * agreed with its check, "Approve anyway". It posts the runs shown, which every other button of the
 * form posts too, now they were shown. It is where the form's action lands (`#problems`, `id`)
 * when nothing else is wrong, its heading taking focus, so a phone opens on it and a screen
 * reader reads the question first, the block an alert besides (clarity review, minor 13).
 */
function confirmConcerns(view: LandingView, typed: Typed, id: string) {
  const confirm = typed.confirm;
  const concerns = view.requirement.concerns ?? [];
  if (!confirm || !concerns.length) return "";
  return html`<div id="${id}" role="alert" aria-labelledby="confirm-title" class="${ui.alert}">${raw(ui.iconConcern)}<h2 id="confirm-title" tabindex="-1" autofocus data-slot="alert-title" class="${ui.alertTitle}">${confirm.outcome} with ${count(concerns.length, "concern")}?</h2><div data-slot="alert-description" class="${ui.alertDescription}"><div class="flex flex-col gap-3"><ul class="flex flex-col gap-1">${concerns.map((c) => html`<li class="text-pretty">${c.sentence}</li>`)}</ul>
<input type="hidden" name="concerns_seen" value="${confirm.seen}">
<button type="submit" name="outcome" value="${confirm.outcome}" formnovalidate class="${ui.button}">${confirm.outcome} anyway</button></div></div></div>`;
}

/** A reason given past a held Check on the decision form, by the run it names. */
export interface GivenReason {
  runId: string;
  kind?: string;
  reason: string;
}

/**
 * Which form a file card's fields post with: a form of its own, where the page has no decision;
 * `inside` the decision's form, as on a participant's page; or the decision's form `by id`, from
 * the card's own place above the comments, as on a Member's page.
 */
type Owner = "own" | "inside" | "by id";

/** The attribute that ties a field outside the decision's form to it. */
const owned = (owner: Owner) => (owner === "by id" ? html` form="decision"` : "");

/**
 * The card a file is added on, with Add file at its end. With a decision it is part of the decision's
 * form (DocuSign's one page, one Finish): Add file posts the form to the link's evidence path, and
 * an Outcome that satisfies posts the file chosen with the decision, so nothing chosen is dropped. A
 * page with no decision has the card as its own form. Each render carries a one-time key, so a post
 * repeated by a reload or a second press adds the file once. Placed before the decision's own
 * fields, it opens with a button that posts nothing, so Enter in its Name field adds nothing.
 */
function uploadCard(secret: string, fields: Markup, owner: Owner) {
  const key = html`<input type="hidden" name="upload_key" value="${randomUUID()}"${owned(owner)}>`;
  const body = (button: Markup) =>
    html`<div class="${ui.cardContent} flex flex-col gap-5 text-base">${key}${fields}${button}</div>`;
  if (owner === "own")
    return html`<form method="post" action="${base(secret)}/evidence" enctype="multipart/form-data" class="${ui.card}">
${body(html`<button type="submit" class="${ui.buttonOutline}">Add file</button>`)}
</form>`;
  return html`<div class="${ui.card}">${owner === "by id" ? html`<button type="submit" form="decision" formmethod="dialog" formnovalidate hidden></button>` : ""}${body(
    html`<button type="submit"${owned(owner)} formaction="${base(secret)}/evidence" class="${ui.buttonOutline}">Add file</button>`,
  )}</div>`;
}

type Choice = { slug: string; name: string };

/**
 * "What is it?": the types to choose from, `chosen` selected, else a prompt when `required`; one
 * type alone is said, not offered as a list of one (ET-10).
 */
const typeSelect = (
  types: Choice[],
  owner: Owner,
  chosen?: string,
  required = false,
  below: Markup[] = [],
) =>
  types.length === 1 && types[0]
    ? html`<div class="flex flex-col gap-2"><span id="upload-type-label" class="${ui.label}">What is it?</span>
<p id="upload-type" aria-labelledby="upload-type-label">${types[0].name}</p><input type="hidden" name="document_type_slug" value="${types[0].slug}"${owned(owner)}>${below}</div>`
    : html`<div class="flex flex-col gap-2"><label for="upload-type" class="${ui.label}">What is it?</label>
<div class="${ui.selectWrapper}" data-size="touch"><select id="upload-type" name="document_type_slug"${owned(owner)}${required ? html` required` : ""} data-size="touch" class="${ui.select}">${required && !chosen ? html`<option value="" selected disabled>Choose one</option>` : ""}${types.map(
        (t) =>
          html`<option value="${t.slug}"${t.slug === chosen ? html` selected` : ""}>${t.name}</option>`,
      )}</select>${raw(ui.selectIcon)}</div>${below}</div>`;

/** The file to add, labelled with what it is and its limit, a refusal said at it. */
const fileField = (label: string, maxBytes: number, problem: string | undefined, owner: Owner) =>
  html`<div class="flex flex-col gap-2"><label for="upload-file" class="${ui.label}">${label}, up to ${fileSizeText(maxBytes)}</label>
${fieldProblem("upload-error", problem)}
<input id="upload-file" type="file" name="file"${owned(owner)} required${describedBy("upload-error", problem)} data-size="touch" class="${ui.input}"></div>`;

/**
 * Where a file is added: "File added" once one was, so the redirect lands on it, or that the file
 * chosen with an Outcome that takes none was not added; then the form.
 */
const uploadSection = (typed: Typed, ...parts: (Markup | string)[]) =>
  html`<div id="upload" class="flex flex-col gap-6">${typed.done === "file" ? alert("success", "File added") : ""}${typed.fileNotAdded ? alert("default", "The file you chose was not added", "Only an outcome that completes this takes a file.") : ""}${parts}</div>`;

/**
 * The form to add a file the Requirement asks for, shown above the decision form. The types
 * still missing come first in the list, and the first of them is chosen; a type whose file would
 * be a new version of a document already added says so under the list. A name is asked for only
 * when some type makes a new document. A refused file says why at the file.
 */
function uploadForm(secret: string, view: LandingView, typed: Typed, owner: Owner) {
  const { upload } = view;
  const problem = fileProblem(typed);
  // Nothing more can be added now, but the reason the last file was not still shows; what a
  // decision asks for shows under its "Not recorded" (`actions`).
  if (!upload.allowed) return typed.uploadRefusal ? refusal("Not added", typed.uploadRefusal) : "";
  const replaces = upload.accepts.map((t) =>
    t.replaces
      ? html`<p class="text-sm text-pretty text-muted-foreground">${t.replaces.sentence}</p>`
      : html``,
  );
  return uploadCard(
    secret,
    html`${upload.stillNeeded ? html`<p class="text-pretty">${upload.stillNeeded}</p>` : ""}
${typeSelect(upload.accepts, owner, upload.accepts[0]?.slug, false, replaces)}
${fileField("File", upload.maxBytes, problem, owner)}
${
  upload.accepts.some((t) => !t.replaces)
    ? html`<div class="flex flex-col gap-2"><label for="upload-name" class="${ui.label}">Name</label>
<p id="upload-name-help" class="text-sm text-muted-foreground">Leave it empty to use the file's name.</p>
<input id="upload-name" type="text" name="name"${owned(owner)} maxlength="${NAME_LENGTH_MAX}" aria-describedby="upload-name-help" data-size="touch" class="${ui.input}"></div>`
    : ""
}`,
    owner,
  );
}

/**
 * A comment on the case, top-level, in markdown as typed (DECISIONS.md, the emailed comment form),
 * under the thread it joins, as GitHub keeps its comment box apart from the review: never between
 * the decision's reason and its buttons. One not posted comes back in the field with why above it.
 */
function commentForm(secret: string, typed: Typed) {
  const problem = typed.comment?.problem;
  return html`<form method="post" action="${base(secret)}/comment#comment" id="comment" class="flex flex-col gap-3">
${typed.done === "comment" ? alert("success", "Comment posted") : ""}
<label for="comment-body" class="${ui.label}">Add a comment</label>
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
 * What must be true before the decision completes the Requirement, under what is asked at the top
 * of the page, so a phone's first screen shows them beside the bar (GitHub's merge box lists its
 * conditions right above Merge): the engine's lines, each after a mark that says whether it holds,
 * the met ones muted. Static, so it needs no script.
 */
function conditionsList(view: LandingView) {
  // A submission's form lists its Checks' runs under it, the same sentence with its reasons, so
  // the Checks' line is not said twice.
  const lines = view.requirement.checklist.filter((l) => !(view.checks && l.kind === "checks"));
  if (!lines.length) return "";
  const summary = view.requirement.checklistSummary;
  // Only what is not met, each Check's concern by what it found; the met ones fold into a count
  // (wave 7, outside O23), as GitHub's merge box counts its passing checks.
  const open = lines.filter((l) => !l.met);
  const met = lines.length - open.length;
  const item = (l: (typeof lines)[number], sentence: string) => {
    const { icon, said } = markOf(l);
    return html`<li class="flex gap-3">${raw(icon)}<p class="text-pretty"><span class="sr-only">${said}: </span>${sentence}</p></li>`;
  };
  const concerns = view.requirement.concerns ?? [];
  const shown = open.flatMap((l) =>
    l.kind === "checks" && concerns.length
      ? concerns.map((c) => item(l, c.sentence))
      : [item(l, l.sentence)],
  );
  return html`<div id="conditions" class="flex flex-col gap-2">${summary ? html`<p id="conditions-summary" class="font-medium text-pretty">${summary}</p>` : ""}<ul aria-label="Before you decide"${summary ? html` aria-describedby="conditions-summary"` : ""} class="flex flex-col gap-2">${shown}${
    met
      ? html`<li class="flex gap-3">${raw(ui.iconChecked)}<p class="text-pretty text-muted-foreground">${conditionsMet(met, open.length > 0)}</p></li>`
      : ""
  }</ul></div>`;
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

/** A ticked ask's posted value: what it is about and the Outcomes it belongs to. */
const askValue = (c: NonNullable<LandingView["asks"]>["candidates"][number]) =>
  JSON.stringify({ about: c.about, outcomes: c.outcomes });

/**
 * What a Return asks the requester to fix, named by hand (A; docs/assisted-submission.md, Return
 * asks): a checkbox per candidate, labelled by its sentence, each posting what it is about and the
 * Outcomes it belongs to; the server keeps a tick for one of those and drops it for any other. Folded,
 * as GitHub details only the verdict chosen, so approving needs no scroll past it: open once a
 * refusal names it or a box is ticked. The Checks' and documents' asks first, then "Change a field"
 * folded again. No script, so the group stands whichever button is pressed. A refusal shows between
 * the legend and the boxes.
 */
function asksFieldset(view: LandingView, typed: Typed) {
  if (!view.asks) return "";
  const problem = typed.asks?.problem;
  const given = new Set(typed.asks?.given ?? []);
  const fields = view.asks.candidates.filter((c) => "field" in c.about);
  const others = view.asks.candidates.filter((c) => !("field" in c.about));
  // The first box as shown takes the id the summary of problems links to (GOV.UK).
  const first = [...others, ...fields][0];
  const box = (c: NonNullable<LandingView["asks"]>["candidates"][number]) =>
    choice(
      "checkbox",
      "asks",
      askValue(c),
      given.has(askValue(c)),
      c.text,
      c === first ? "asks-first" : undefined,
    );
  const open = (list: typeof fields) => list.some((c) => given.has(askValue(c)));
  const nested = fields.length
    ? html`<details${open(fields) ? html` open` : ""}><summary class="${textLink} flex min-h-11 cursor-pointer items-center">Change a field (${fields.length})</summary><div class="flex flex-col">${fields.map(box)}</div></details>`
    : "";
  return html`<details id="asks"${problem || given.size ? html` open` : ""}><summary class="${textLink} flex min-h-11 cursor-pointer items-center">If you send it back: what must they fix?</summary>
<fieldset class="${fieldsetClasses} mt-2" aria-describedby="${`asks-help${problem ? " asks-error" : ""}`}">
<legend class="px-1 font-medium">Asks</legend>
<p id="asks-help" class="text-sm text-muted-foreground">Tick what the requester must fix if you send this back.</p>
${fieldProblem("asks-error", problem)}
<div class="flex flex-col">${others.map(box)}</div>${nested}
</fieldset></details>`;
}

/** An Outcome's look: the satisfying one in the brand colour, a rejection or veto destructive. */
const outcomeClasses = (o: { effect: OutcomeEffect }) =>
  o.effect === "satisfies"
    ? ui.button
    : o.effect === "rejects" || o.effect === "vetoes"
      ? ui.buttonDestructive
      : ui.buttonOutline;

/**
 * An Outcome's button, posting its name and skipping the file field's own check, so Return or
 * Reject never waits on a file. While Evidence is missing, the satisfying one is described by the
 * line that says what it needs, and disabled where the page cannot take it; the server refuses it
 * either way. Its name sits in a span that ends in an ellipsis rather than widen the bar.
 */
const outcomeButton = (
  o: { name: string; effect: OutcomeEffect },
  blocked: Blocked | undefined,
  extra: { form?: string; classes?: string } = {},
) => {
  const needs = isSatisfying(o.effect) && blocked;
  return html`<button type="submit"${extra.form ? html` form="${extra.form}"` : ""} name="outcome" value="${o.name}" formnovalidate${needs ? html`${needs.here ? "" : html` disabled`} aria-describedby="decide-line"` : ""} class="${outcomeClasses(o)}${extra.classes ? ` ${extra.classes}` : ""}"><span class="truncate">${o.name}</span></button>`;
};

/**
 * The decision's form, posting to the link's decide path and opening at `#problems` when refused,
 * the summary of its problems at the form's top (GOV.UK's error summary),
 * with the Evidence it cites; as multipart only where the page takes a file, so a decision alone
 * stays a small form. Enter in a field submits the form by its first button, which, by the dialog
 * method, posts nothing.
 */
const decisionShell = (
  secret: string,
  evidence: { id: string }[],
  inner: Markup,
  at: Anchors,
  typed: Typed,
) =>
  html`<form method="post" action="${base(secret)}/decide#problems" id="decision"${at.file ? html` enctype="multipart/form-data"` : ""} class="flex flex-col gap-3">
${confirmsAlone(typed, at) ? "" : errorSummary(decisionProblems(typed, at))}
<button type="submit" formmethod="dialog" formnovalidate hidden></button>
${evidence.map((e) => html`<input type="hidden" name="evidence_id" value="${e.id}">`)}
${inner}
</form>`;

/** Whether a held press's confirmation is all the form says, so it is where the action lands. */
const confirmsAlone = (typed: Typed, at: Anchors) =>
  typed.confirm !== undefined && decisionProblems(typed, at).length === 0;

/**
 * The fields a refused decision's page has, which the summary links its problems to: the id of
 * its file field, null where it takes none, and whether it shows the asks, so no link leads
 * nowhere (clarity review, minor 11).
 */
interface Anchors {
  file: string | null;
  asks: boolean;
}

/** The problem at the page's file field: the file refused, else the file a decision asks for. */
const fileProblem = (typed: Typed) => typed.uploadRefusal ?? typed.missingAsk;

/** The decision's reason, `label`led, its help under the label and a missing one said between. */
function reasonField(label: string, help: string, typed: Typed) {
  const missing = typed.refusal?.code === "rationale-required" ? typed.refusal.message : undefined;
  return html`<div class="flex flex-col gap-2"><label for="reason" class="${ui.label}">${label}</label>
<p id="reason-help" class="text-sm text-muted-foreground">${help}</p>
${fieldProblem("reason-error", missing)}
<textarea id="reason" name="rationale" rows="3" maxlength="${COMMENT_MAX}"${describedBy("reason-error", missing, "reason-help")} class="${ui.textarea}">${typed.rationale ?? ""}</textarea></div>`;
}

/** A refusal said nowhere else, above the form it concerns: "Not recorded" and why. */
function notRecorded(typed: Typed, saidAtField: (code: string) => boolean, more?: string) {
  const code = typed.refusal?.code ?? "";
  const said = [saidAtField(code) ? undefined : typed.refusal?.message, more].filter(Boolean);
  return said.length ? refusal("Not recorded", said.join(" ")) : "";
}

/**
 * Every problem a refused decision left at a field of its form, for the summary that opens it
 * (`errorSummary`; owner, 24 October), each linked to its field. A refusal no field shows is said
 * once, in "Not recorded" above the form, and not again here (interaction standard FB-5).
 */
function decisionProblems(typed: Typed, at: Anchors): PageProblem[] {
  const file = fileProblem(typed);
  const code = typed.refusal?.code ?? "";
  const field = code === "rationale-required" ? "reason" : atCondition(code) ? "condition" : null;
  const checks = Object.entries(typed.checks?.problems ?? {}).map(([id, text]) => ({
    field: `check-reason-${id}`,
    text,
  }));
  return [
    ...(typed.refusal && field ? [{ field, text: typed.refusal.message }] : []),
    ...checks,
    ...(typed.asks?.problem && at.asks ? [{ field: "asks-first", text: typed.asks.problem }] : []),
    ...(file && at.file ? [{ field: at.file, text: file }] : []),
  ];
}

/** Every problem on the page, which its title says first ("Error: "). */
const pageProblems = (typed: Typed, at: Anchors): PageProblem[] => [
  ...decisionProblems(typed, at),
  // Said under "Not recorded" or "Not added" where the page has no field for them.
  ...(!at.file && fileProblem(typed) ? [{ text: fileProblem(typed) as string }] : []),
  ...(!at.asks && typed.asks?.problem ? [{ text: typed.asks.problem }] : []),
  ...(typed.refusal ? [{ text: typed.refusal.message }] : []),
  ...(typed.comment?.problem ? [{ field: "comment-body", text: typed.comment.problem }] : []),
  ...(typed.cant?.problem ? [{ field: "cant-reason", text: typed.cant.problem }] : []),
];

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
  // The reason sits last, right above the bar's buttons, its help saying when it is needed, so it
  // is never taken for the comment box (outside O24).
  const reason = html`${hints.length ? conditionField(hints.join(" "), typed) : ""}${reasonField("Reason", view.reasonHelp, typed)}`;
  return decisionShell(
    secret,
    view.evidence,
    html`${confirmConcerns(view, typed, confirmsAlone(typed, landingAnchors(view)) ? "problems" : "confirm")}${checksList(view, typed)}
${asksFieldset(view, typed)}${reason}`,
    landingAnchors(view),
    typed,
  );
}

/**
 * Where a file is added beside a decision: under the Evidence, above the comments, near what is
 * asked (DocuSign leads to the required field), its fields posting with the decision's form by its
 * id; "File added" and a refusal at it show here.
 */
const fileCard = (secret: string, view: LandingView, typed: Typed) =>
  uploadSection(typed, uploadForm(secret, view, typed, "by id"));

/**
 * The line over the bar's buttons: why the satisfying Outcome cannot record yet, or, while a
 * condition is not met, the engine's count of them, a link up to the list, so the person sees why
 * before pressing (GitHub's "Merging is blocked" sits over Merge). None once ready.
 */
function barLine(view: LandingView) {
  const { blocked, checklist, checklistSummary } = view.requirement;
  const line = (inner: Markup | string) =>
    html`<p id="decide-line" class="line-clamp-2 text-sm text-pretty">${inner}</p>`;
  // Where the page takes the file, the line leads to it.
  if (blocked)
    return line(
      blocked.here
        ? html`<a href="#upload" class="${textLink}">${blocked.sentence}</a>`
        : blocked.sentence,
    );
  if (!checklistSummary || checklist.every((l) => l.met)) return "";
  return line(html`<a href="#conditions" class="${textLink}">${checklistSummary}</a>`);
}

/**
 * The Outcomes' buttons, held at the foot of the screen however far the page is read, as DocuSign
 * keeps Finish in its bar: CSS alone (`position: sticky`), so it needs no script, at the end of the
 * page so it rests above the footer once the page is read to its end. Each posts the decision form
 * by its id; the satisfying Outcome leads, then the others, a rejection or veto in the destructive
 * colour. A group named for what it does, so a screen reader finds it as one place, under the line
 * that says what still stands in the way. Its height is bounded, so what takes focus stops above it
 * (the page's bottom scroll padding): the line at most two lines, the buttons in one row.
 */
function decisionBar(view: LandingView) {
  const ordered = [
    ...view.outcomes.filter((o) => o.effect === "satisfies"),
    ...view.outcomes.filter((o) => o.effect !== "satisfies"),
  ];
  return html`<div class="sticky bottom-0 z-10 -mx-5 flex flex-col gap-2 border-t bg-background px-5 py-3">${barLine(view)}<div role="group" aria-label="Decide" class="flex gap-3">${ordered.map(
    (o) =>
      outcomeButton(o, view.requirement.blocked, { form: "decision", classes: "min-w-0 flex-1" }),
  )}</div></div>`;
}

/** Whether this person may decide the Requirement now, signed in as it needs or not. */
const mayDecide = (view: LandingView) => !view.cannotDecide && view.outcomes.length > 0;

/** Whether the page shows the decision form, and so its bar. */
const decides = (view: LandingView, signedInAs?: string) =>
  !signedInAs && !(view.signIn.required && !view.signIn.satisfied) && mayDecide(view);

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
<input id="condition" type="text" name="condition_text" maxlength="${NAMED_MAX}" value="${typed.conditionText ?? ""}"${describedBy("condition-error", missing, "condition-help")} data-size="touch" class="${ui.input}"></div>`;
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
    [
      view.asks ? undefined : typed.asks?.problem,
      landingAnchors(view).file ? undefined : typed.missingAsk,
    ]
      .filter(Boolean)
      .join(" "),
  );
  // A task an operation completes is done on the case page, through sign-in (wave 7).
  if (view.task)
    return html`<div class="flex flex-col gap-4"><p class="text-pretty">${view.task.sentence}</p><a href="${view.task.href}" class="${ui.button}">${view.task.action}</a></div>`;
  if (!mayDecide(view))
    return uploadSection(
      typed,
      uploadForm(secret, view, typed, "own"),
      alert("default", "You cannot decide now", view.cannotDecide),
    );
  return html`${refused}${decisionForm(secret, view, typed)}`;
}

/** A deadline, the engine's sentence; once passed, with the clock, in amber. */
const dueLine = (r: { due?: string; overdue: boolean }) =>
  r.due
    ? r.overdue
      ? html`<p class="flex items-center gap-2 text-warning">${raw(ui.iconOverdue)}${r.due}</p>`
      : html`<p>${r.due}</p>`
    : "";

type Fact = { label: string; value: string };

/** The facts as a list of labels and values, divided. */
const factList = (items: Fact[]) =>
  html`<dl class="divide-y border-t">${items.map((f) => html`<div class="flex flex-col gap-0.5 py-3"><dt class="text-sm text-muted-foreground">${f.label}</dt><dd class="wrap-anywhere">${f.value}</dd></div>`)}</dl>`;

/**
 * The key few facts, then every other folded under how many there are, so nothing leaves the page
 * and the decision is not buried under them (Brex's approval shows the amount and vendor first).
 */
const facts = (key: Fact[], more: Fact[]) =>
  key.length || more.length
    ? html`<div class="flex flex-col gap-2">${key.length ? factList(key) : ""}${
        more.length
          ? html`<details><summary class="${textLink} flex min-h-11 cursor-pointer items-center">${count(more.length, "more fact")}</summary>${factList(more)}</details>`
          : ""
      }</div>`
    : "";

/**
 * What the Requirement still needs of this person: its name, who it waits on and when it is due,
 * the decision's conditions when they may decide, else what is missing, then, quietly, why this
 * person may act and why the Requirement applies.
 */
function asked(view: LandingView) {
  const r = view.requirement;
  // Beside a decision the conditions say what is missing and the deadline, each once.
  const conditions = mayDecide(view) ? conditionsList(view) : "";
  const listed = (kind: string) => conditions !== "" && r.checklist.some((l) => l.kind === kind);
  return html`<section class="flex flex-col gap-3">
${subheading(r.name)}
${r.explanation ? html`<p class="text-pretty">${r.explanation}</p>` : ""}
${listed("deadline") ? "" : dueLine(r)}
${conditions}
${
  r.missing.length && !listed("evidence")
    ? html`<div class="flex flex-col gap-1"><p>Still needed:</p><ul class="list-disc space-y-1 pl-5">${r.missing.map((m) => html`<li>${m}</li>`)}</ul></div>`
    : ""
}
${r.whyRequired ? html`<p class="text-sm text-pretty text-muted-foreground">${r.whyRequired}</p>` : ""}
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
 * The case's discussion: the latest threads, oldest first, each comment's author and time, then
 * its markdown rendered, or that it was deleted; replies under their comment; then the box to add
 * one, where the person may post it.
 */
function comments(secret: string, view: LandingView, typed: Typed, mayPost: boolean) {
  const form = mayPost && view.mayComment ? commentForm(secret, typed) : "";
  if (!view.comments.length && !form) return "";
  const item = (c: LandingComment): Markup =>
    html`<li class="flex flex-col gap-1"><p class="flex flex-wrap items-baseline gap-x-2 text-sm"><span class="font-medium">${c.author}</span><span class="text-muted-foreground">${c.at}</span></p>${
      c.body === null
        ? html`<p class="text-muted-foreground">${c.deletedBy ? `Deleted by ${c.deletedBy}` : "Deleted"}</p>`
        : html`<div class="${ui.comment.body}">${raw(commentHtml(c.body, { names: view.names, classes: ui.comment }))}</div>`
    }${c.replies.length ? html`<ul class="mt-3 ml-6 flex flex-col gap-4 border-l pl-4">${c.replies.map(item)}</ul>` : ""}</li>`;
  return html`<section class="flex flex-col gap-3">
${subheading("Comments")}
${view.earlierText ? html`<p class="text-sm text-muted-foreground">${view.earlierText}</p>` : ""}
${view.comments.length ? html`<ul class="flex flex-col gap-5">${view.comments.map(item)}</ul>` : ""}
${form}
</section>`;
}

/** The fold's form: Step aside while others asked may decide, else tell whoever may reassign. */
function cantForm(
  secret: string,
  typed: Typed,
  aside: NonNullable<LandingView["cantDo"]>["aside"],
  told: string[] | undefined,
) {
  const problem = typed.cant?.problem;
  const field = (label: string, rows: number) =>
    html`<label for="cant-reason" class="${ui.label}">${label}</label>
${fieldProblem("cant-error", problem)}
<textarea id="cant-reason" name="reason" rows="${rows}" maxlength="${COMMENT_MAX - 200}"${describedBy("cant-error", problem)} class="${ui.textarea}">${typed.cant?.text ?? ""}</textarea>`;
  if (aside)
    return html`<form method="post" action="${base(secret)}/aside#cant" class="flex flex-col gap-3">
<p class="text-sm text-pretty text-muted-foreground">${stepAside.offer(aside.others, aside.kind)}</p>
${field(stepAside.reasonLabel, 2)}
<button type="submit" class="${ui.buttonOutline}">${stepAside.button}</button>
</form>`;
  if (!told) return "";
  return html`<form method="post" action="${base(secret)}/cant#cant" class="flex flex-col gap-3">
<p class="text-sm text-pretty text-muted-foreground">${cantDo.offer(told)}</p>
${field("Why?", 3)}
<button type="submit" class="${ui.buttonOutline}">${cantDo.button(told)}</button>
</form>`;
}

/**
 * "Can't do this?" (DECISIONS.md, from an emailed page a person may say "I can't do this"), folded
 * under the decision and apart from it, as DocuSign keeps Decline and Assign to someone else in
 * its other actions beside Finish (wave 7, outside O25): while others asked may decide it, Step
 * aside, so it waits on them alone and they are told at once; else a reason, posted as a comment
 * that tells whoever may reassign it, the person staying asked; and, for one who may reassign, the
 * way to sign in and do it, so a forwarded link never chooses anyone. Open once sent or refused.
 */
function cantDoFold(secret: string, view: LandingView, typed: Typed, mayPost: boolean) {
  const shown = view.cantDo;
  if (!shown) return "";
  const aside = mayPost ? shown.aside : undefined;
  const tells = !aside && mayPost && view.mayComment && shown.told.length > 0;
  if (!aside && !tells && !shown.reassign) return "";
  const sent = typed.done === "cant" || typed.done === "aside";
  const reassign = shown.reassign
    ? html`<a href="${shown.reassign}" class="${textLink} flex min-h-11 items-center">Sign in to reassign</a>`
    : "";
  const done =
    typed.done === "aside" && aside ? stepAside.done(aside.others) : cantDo.told(shown.told);
  const body = sent
    ? alert("success", done)
    : cantForm(secret, typed, aside, tells ? shown.told : undefined);
  return html`<details id="cant"${typed.cant?.problem || sent ? html` open` : ""}><summary class="${textLink} flex min-h-11 cursor-pointer items-center">Can't do this?</summary>
<div class="mt-2 flex flex-col gap-4">${body}${reassign}</div></details>`;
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
    titleOf(view.case.title, pageProblems(typed, landingAnchors(view))),
    html`${header(view.organization.name, view.recipient.name)}
${caseHeading(view.case)}
${view.case.ended ? alert("default", view.case.ended) : ""}
${asked(view)}
${facts(view.case.facts, view.case.moreFacts)}
${evidence(secret, view)}
${decides(view, other) ? fileCard(secret, view, typed) : ""}
${comments(secret, view, typed, !other && !(view.signIn.required && !view.signIn.satisfied))}
${actions(secret, view, typed, other)}
${decides(view, other) ? decisionBar(view) : ""}
${other ? "" : cantDoFold(secret, view, typed, !(view.signIn.required && !view.signIn.satisfied))}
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
  view: UsedLinkView & { organization: string; decided: string; fileNotAdded?: boolean },
) {
  const { next } = view;
  return page(
    c,
    200,
    view.case.title,
    html`${header(view.organization, view.recipient)}
${caseHeading(view.case)}
${alert("success", "Decision recorded", view.decided)}
${view.fileNotAdded ? alert("default", "The file you chose was not added", "Only an outcome that completes this takes a file.") : ""}
${
  next.ended || next.open.length
    ? html`<section class="flex flex-col gap-3">${subheading("What happens next")}${
        next.ended
          ? html`<p class="text-pretty">${next.ended}</p>`
          : html`<dl class="flex flex-col gap-3">${next.open.map((r) => html`<div class="flex flex-col gap-0.5"><dt class="font-medium">${r.name}</dt><dd class="text-pretty text-muted-foreground">${r.explanation}</dd></div>`)}</dl>`
      }</section>`
    : ""
}
${reasonGiven(view.reason)}
${facts(view.facts, view.moreFacts)}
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
const fileItem = (secret: string, e: Item & Partial<ParticipantView["evidence"][number]>) => {
  const name = e.downloadable
    ? html`<a href="${base(secret)}/evidence/${e.id}" class="${textLink}">${e.label}</a>`
    : html`<span>${e.label}</span>`;
  // A file sent back reads as not counting: struck and muted, with the day it came back (ET-10).
  if (e.sentBack)
    return html`<li class="flex flex-col gap-0.5 wrap-anywhere text-muted-foreground"><del>${name}</del><p class="text-sm">Sent back ${e.sentBack}</p></li>`;
  return html`<li class="flex flex-col gap-0.5 wrap-anywhere">${name}<p class="flex flex-wrap gap-x-3 text-sm text-muted-foreground empty:hidden">${[e.file, e.version, e.when, e.added].flatMap((x) => (x ? [html`<span>${x}</span>`] : []))}</p></li>`;
};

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
 * What is asked for, one row per document (wave 7, outside slice B; Tally's file question): each
 * row its type, ticked once a current file of it is here, the files under it, and its own file
 * field, `file[<type>]`, in the decision's one form, so one Submit adds every file chosen and
 * submits. No "What is it?": the row says what the file is. A refusal shows above the rows, and
 * focus lands on the first row still missing (O12).
 */
function askedRows(secret: string, view: ParticipantView, typed: Typed) {
  const { upload } = view;
  const problem = fileProblem(typed);
  const files = (slug: string | null) => view.evidence.filter((e) => e.typeSlug === slug);
  const needed = view.needed.filter((t) => upload.accepts.some((a) => a.slug === t.slug));
  // A type taken but not asked for, as a condition's are, keeps "What is it?" on a row of its own.
  const others = upload.accepts.filter((a) => !needed.some((t) => t.slug === a.slug));
  const first = needed.find((t) => t.missing)?.slug;
  const refusedHere = !!(problem || typed.refusal);
  // A type a Return asks for again says what to do with it: "Replace the performance report" (ET-10).
  const sentBack = (slug: string) => files(slug).some((e) => e.sentBack);
  const rows = needed.map(
    (t) =>
      html`<li class="flex gap-3">${raw(t.missing ? ui.iconUnchecked : ui.iconChecked)}<div class="flex min-w-0 flex-1 flex-col gap-2"><label for="file-${t.slug}" class="font-medium">${sentBack(t.slug) ? pageWords.replace(t.name) : t.name}<span class="sr-only">${t.missing ? ", still needed" : ", added"}</span></label>${
        files(t.slug).length
          ? html`<ul class="flex flex-col gap-1">${files(t.slug).map((e) => fileItem(secret, e))}</ul>`
          : ""
      }<input id="file-${t.slug}" type="file" name="file[${t.slug}]"${refusedHere && t.slug === first ? html` autofocus` : ""}${describedBy("upload-error", problem)} data-size="touch" class="${ui.input}"></div></li>`,
  );
  // The type a Return asks for again where it is one of these, else the one type left, chosen, so
  // nothing is asked that only one answer fits (ET-10); with several, "Choose one".
  const chosen =
    others.find((o) => o.slug === upload.chosen)?.slug ??
    (others.length === 1 ? others[0]?.slug : undefined);
  const other = others.length
    ? html`<div class="flex flex-col gap-5">${needed.length ? html`<p class="font-medium">Anything else</p>` : ""}
${typeSelect(others, "inside", chosen, true)}
${fileField("File", upload.maxBytes, needed.length ? undefined : problem, "inside")}</div>`
    : "";
  return html`<section id="upload" class="flex flex-col gap-3">${needed.length ? subheading("Asked for") : ""}
${typed.done === "file" ? alert("success", "File added") : ""}${typed.fileNotAdded ? alert("default", "The file you chose was not added", "Only an outcome that completes this takes a file.") : ""}
${needed.length ? fieldProblem("upload-error", problem) : ""}
<input type="hidden" name="upload_key" value="${randomUUID()}">
${needed.length ? html`<ul class="flex flex-col gap-5">${rows}</ul>` : ""}
${other}
${needed.length ? html`<p class="text-sm text-muted-foreground">Each file up to ${fileSizeText(upload.maxBytes)}.</p>` : ""}</section>`;
}

/**
 * The decision as the participant sees it, one form with the file to add (DocuSign's one page and
 * its Finish last): the line that says nothing is missing, or what to add first; their optional
 * note, which posts with it; then the satisfying Outcome's button, and any other Outcome. A refusal
 * of the note shows at it, any other above the form.
 */
function participantDecision(secret: string, view: ParticipantView, typed: Typed) {
  const takesFiles = participantAnchors(view).file !== null;
  if (!view.outcomes.length) return "";
  const line = view.blocked?.sentence ?? view.ready;
  const unsaid = takesFiles ? undefined : typed.missingAsk;
  return html`${notRecorded(typed, (code) => code === "rationale-required", unsaid)}${decisionShell(
    secret,
    view.evidence,
    html`${takesFiles ? askedRows(secret, view, typed) : ""}
${line ? html`<p id="decide-line" class="text-pretty">${view.blocked?.here && takesFiles ? html`<a href="#upload" class="${textLink}">${line}</a>` : line}</p>` : ""}
${reasonField("Note", view.noteHelp, typed)}
<div class="mt-3 flex flex-col gap-3">${view.outcomes.filter((o) => o.effect === "satisfies").map((o) => outcomeButton(o, view.blocked))}
${view.outcomes.filter((o) => o.effect !== "satisfies").map((o) => outcomeButton(o, view.blocked))}</div>`,
    participantAnchors(view),
    typed,
  )}`;
}

/** The landing page's fields: its upload form's file, while it may add one, and its asks. */
const landingAnchors = (view: LandingView): Anchors => ({
  file: view.upload.allowed ? "upload-file" : null,
  asks: !!view.asks,
});

/** A participant's page's fields: the rows of what is asked for, while it may add one; no asks. */
const participantAnchors = (view: ParticipantView): Anchors => ({
  file: view.upload.allowed && view.upload.accepts.length > 0 ? "upload" : null,
  asks: false,
});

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
    titleOf(r.name, pageProblems(typed, participantAnchors(view))),
    html`${header(view.organization.name, view.recipient.name, true)}
${headed(view.ask, view.caseLine)}
${view.condition ? html`<blockquote class="border-l-2 pl-4 text-pretty wrap-anywhere">${view.condition}</blockquote>` : ""}
${returnedTo(view)}
${r.hint && !view.returned ? html`<p class="text-pretty">${r.hint}</p>` : ""}
${dueLine(r)}
${view.outcomes.length && view.upload.allowed && view.upload.accepts.length ? "" : neededList(secret, view)}
${participantDecision(secret, view, typed)}
${footer([view.addedYou, view.link.life])}`,
  );
}

/**
 * The access code's page (wave 7; docs/api-surface.md, Emailed pages): before an External
 * Participant sees what a Requirement asking for one asks, who it is for, why a code is asked, and
 * one field to enter it, a server form with no script; once none is set, who to ask; once locked,
 * that the Organization was told. The code typed is never put back in the field.
 */
export function accessCodePage(
  c: Context,
  status: PageStatus,
  secret: string,
  gate: Extract<AccessGate, { organization: string }>,
  problem?: string,
) {
  const title = gate.state === "locked" ? "This is held" : "Enter your access code";
  const body =
    gate.state === "unset"
      ? html`<p class="text-pretty">${accessCode.unset(gate.organization)}</p>`
      : gate.state === "locked"
        ? html`<p class="text-pretty">${accessCode.locked(gate.organization)}</p>`
        : html`<p class="text-pretty">${accessCode.ask(gate.organization, gate.inviter !== null)}</p>
<form method="post" action="${base(secret)}/access-code" class="flex flex-col gap-3">
<label for="access-code" class="${ui.label}">Access code</label>
${fieldProblem("access-code-error", problem)}
<input id="access-code" type="text" name="code" required autofocus maxlength="64" autocomplete="off" autocapitalize="characters" spellcheck="false"${describedBy("access-code-error", problem)} data-size="touch" class="${ui.input}">
<button type="submit" class="${ui.button}">Continue</button>
</form>`;
  return page(
    c,
    status,
    title,
    html`${header(gate.organization, gate.recipient, true)}
${heading(title)}
${body}`,
  );
}

/** What the page after a participant acts says, from their page before it. */
export type ParticipantDone = Pick<ParticipantView, "done" | "caseLine" | "next"> & {
  organization: { name: string };
  recipient: { name: string };
  evidence: { label: string }[];
  fileNotAdded?: boolean;
};

/** The page after a participant acts: `done`, the files it sent, and what happens next. */
export function participantDonePage(c: Context, view: ParticipantDone) {
  const title = view.done;
  return page(
    c,
    200,
    title,
    html`${header(view.organization.name, view.recipient.name, true)}
${headed(title, view.caseLine)}
${view.fileNotAdded ? alert("default", "The file you chose was not added") : ""}
${view.evidence.length ? html`<ul class="flex flex-col gap-1">${view.evidence.map((e) => html`<li class="wrap-anywhere">${e.label}</li>`)}</ul>` : ""}
<p class="text-pretty">${view.next}</p>
${thanks}`,
  );
}
