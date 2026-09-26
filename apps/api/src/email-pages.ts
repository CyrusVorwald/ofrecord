import { formatDate } from "@ofrecord/engine";
import {
  EMAIL_UPLOAD_MAX_BYTES,
  type LandingView,
  type LinkRejection,
  linkRejectionMessages,
} from "@ofrecord/service";
import type { Context } from "hono";
import { html } from "hono/html";
import { notice, type PageStatus, page, pagePolicy } from "./pages.ts";

/**
 * The views of the emailed pages (docs/product-principles.md, 5): the page a link opens, the pages
 * for a link that does not open or needs a sign-in, and the forms on them. No script; every action
 * is a form post back to the link's own path.
 */

/**
 * The page's links go nowhere but back here, forms post only here, and no other site may frame it
 * to trick a press of an Outcome button.
 */
export const emailPolicy = pagePolicy;
/** A page with the sign-out form: sign-out ends at the identity provider, so form posts may leave. */
const policyWithSignOut = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

export const base = (secret: string) => `/email/${secret}`;

function resendForm(secret: string) {
  return html`<form method="post" action="${base(secret)}/resend">
<p>If this still needs you, we can send a new link to the address we have for you.</p>
<button type="submit">Send me a new link</button>
</form>`;
}

/** The page for a link that does not open: 404 when unknown, 410 with a resend form otherwise. */
export function rejectionPage(
  c: Context,
  secret: string,
  reason: LinkRejection,
  status?: PageStatus,
) {
  const title = linkRejectionMessages[reason];
  if (reason === "unknown") {
    return notice(c, status ?? 404, title, "Check that you opened the whole link from the email.");
  }
  return page(c, status ?? 410, title, html`<h1>${title}</h1>${resendForm(secret)}`);
}

/** Who is signed in on this browser when the link is someone else's, and the way out. */
const signedInAsSomeoneElse = (signedInAs: string, recipient: string) =>
  html`<p>You are signed in as ${signedInAs}. This request is for ${recipient}.</p>
<form method="post" action="/auth/sign-out"><button type="submit">Sign out</button></form>`;

/** The page for a decision that needs the recipient's own sign-in on this browser. */
export function signInPage(
  c: Context,
  status: PageStatus,
  view: { recipient: string; signedInAs?: string; href: string },
) {
  if (view.signedInAs) {
    return page(
      c,
      status,
      "Signed in as someone else",
      html`<h1>Signed in as someone else</h1>${signedInAsSomeoneElse(view.signedInAs, view.recipient)}`,
      { csp: policyWithSignOut },
    );
  }
  return notice(
    c,
    status,
    "Sign in to decide",
    `This decision needs ${view.recipient} to sign in first.`,
    html`<a href="${view.href}">Sign in to decide</a>`,
  );
}

export interface Typed {
  outcome?: string;
  rationale?: string;
  refusal?: string;
  /** Why the file was not attached. */
  uploadRefusal?: string;
  /** What was just done: "Attached Laptop quote." */
  done?: string;
}

const megabytes = (bytes: number) => `${Math.floor(bytes / (1024 * 1024))} MB`;
export const fileTooLarge = `The file is larger than ${megabytes(EMAIL_UPLOAD_MAX_BYTES)}. Nothing was attached.`;

/**
 * The form to attach a file the Requirement asks for, shown above the Outcome forms. The types
 * still missing come first in the list, and the first of them is chosen.
 */
function uploadForm(secret: string, view: LandingView, typed: Typed) {
  const { upload } = view;
  if (!upload.allowed) {
    // Nothing more can be attached now, but the reason the last file was not still shows.
    return typed.uploadRefusal
      ? html`<p class="alert" role="alert">${typed.uploadRefusal}</p>`
      : "";
  }
  const missing = new Set(upload.missingTypes.map((t) => t.slug));
  const types = [
    ...upload.missingTypes,
    ...upload.acceptedTypes.filter((t) => !missing.has(t.slug)),
  ];
  return html`<form method="post" action="${base(secret)}/evidence" enctype="multipart/form-data">
${
  upload.missingTypes.length
    ? html`<p>Attach what is still needed: ${upload.missingTypes.map((t) => t.name).join(", ")}.</p>`
    : html`<p>Attach a newer file if something changed.</p>`
}
${typed.uploadRefusal ? html`<p class="alert" role="alert">${typed.uploadRefusal}</p>` : ""}
<label for="upload-type">What is it?</label>
<select id="upload-type" name="document_type_slug">${types.map(
    (t, i) => html`<option value="${t.slug}"${i === 0 ? html` selected` : ""}>${t.name}</option>`,
  )}</select>
<label for="upload-file">File, up to ${megabytes(upload.maxBytes)}</label>
<input id="upload-file" type="file" name="file" required>
<label for="upload-name">Name. Optional; the file's name otherwise.</label>
<input id="upload-name" type="text" name="name" maxlength="200">
<button type="submit">Attach file</button>
</form>`;
}

function outcomeForm(
  secret: string,
  view: LandingView,
  outcome: LandingView["outcomes"][number],
  index: number,
  typed: Typed,
) {
  const id = `why-${index}`;
  const kept = typed.outcome === outcome.name ? (typed.rationale ?? "") : "";
  return html`<form method="post" action="${base(secret)}/decide">
<input type="hidden" name="outcome" value="${outcome.name}">
${view.evidence.map((e) => html`<input type="hidden" name="evidence_id" value="${e.id}">`)}
<label for="${id}">${outcome.rationaleRequired ? `Why? Required for ${outcome.name}.` : "Why? Optional."}</label>
<textarea id="${id}" name="rationale" rows="2"${outcome.rationaleRequired ? html` required` : ""}>${kept}</textarea>
<button type="submit"${outcome.effect === "satisfies" ? html` class="primary"` : ""}>${outcome.name}</button>
</form>`;
}

/** What the person can do here: the Outcome forms, or why not. */
function actions(secret: string, view: LandingView, typed: Typed, signedInName?: string) {
  if (view.signIn.required && !view.signIn.satisfied) {
    const other = view.signIn.wrongActorName ?? signedInName;
    return other
      ? signedInAsSomeoneElse(other, view.recipient.name)
      : html`<p>This decision needs you to sign in first.</p>
<p><a href="${view.signIn.href}">Sign in to decide</a></p>`;
  }
  const done = typed.done ? html`<p class="done" role="status">${typed.done}</p>` : "";
  if (view.cannotDecide || view.outcomes.length === 0) {
    return html`${done}${uploadForm(secret, view, typed)}
<p class="alert">${view.cannotDecide ?? "You cannot record a decision on this now."}</p>`;
  }
  return html`${done}${uploadForm(secret, view, typed)}
${typed.refusal ? html`<p class="alert" role="alert">${typed.refusal}</p>` : ""}
${view.outcomes.map((o, i) => outcomeForm(secret, view, o, i, typed))}`;
}

export function landingPage(
  c: Context,
  status: PageStatus,
  secret: string,
  view: LandingView,
  typed: Typed = {},
  signedInName?: string,
) {
  const r = view.requirement;
  const blocked = view.signIn.required && !view.signIn.satisfied;
  const signOut = blocked && Boolean(view.signIn.wrongActorName ?? signedInName);
  const title = `${view.case.processName}, Case ${view.case.number}`;
  // The explanation says who it waits on and when it is due; the missing Evidence is listed below.
  return page(
    c,
    status,
    title,
    html`<header><p><strong>${view.organization.name}</strong></p><p class="muted">For ${view.recipient.name}</p></header>
<h1>${title}</h1>
${view.case.objectName !== view.case.processName ? html`<p class="muted">${view.case.objectName}</p>` : ""}
${view.case.ended ? html`<p class="alert">${view.case.ended}</p>` : ""}
${
  view.case.facts.length
    ? html`<dl>${view.case.facts.map((f) => html`<dt>${f.label}</dt><dd>${f.value}</dd>`)}</dl>`
    : ""
}
<h2>${r.name}</h2>
<p>${r.whyRequired}</p>
${r.explanation ? html`<p>${r.explanation}${r.overdue ? html` <span class="overdue">Overdue</span>` : ""}</p>` : ""}
${
  r.missing.length
    ? html`<p>Still needed:</p><ul>${r.missing.map((m) => html`<li>${m}</li>`)}</ul>`
    : ""
}
<h2>Evidence</h2>
${
  view.evidence.length
    ? html`<ul>${view.evidence.map(
        (e) =>
          html`<li>${
            e.downloadable
              ? html`<a href="${base(secret)}/evidence/${e.id}">${e.label}</a>`
              : e.label
          }${e.towardName ? html` <span class="muted">(${e.towardName})</span>` : ""}</li>`,
      )}</ul>`
    : html`<p class="muted">Nothing is attached to this Case yet.</p>`
}
${view.recipient.whyMayAct ? html`<p>${view.recipient.whyMayAct}</p>` : ""}
${actions(secret, view, typed, signedInName)}
<footer><p>This link records one decision and stops working on ${formatDate(view.link.expiresAt)}.</p>
<p>Not ${view.recipient.name}? This link was sent to them. Close this page.</p></footer>`,
    signOut ? { csp: policyWithSignOut } : {},
  );
}
