import type { Db } from "@ofrecord/db";
import { formatDate } from "@ofrecord/engine";
import type { Clock } from "@ofrecord/ports";
import { Evaluation } from "@ofrecord/schemas";
import {
  EMAIL_UPLOAD_MAX_BYTES,
  isServiceError,
  type LandingView,
  type LinkRejection,
  linkRejectionMessages,
  type ResolvedLink,
  type Service,
} from "@ofrecord/service";
import { type Context, type Env, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { html } from "hono/html";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { type Caller, callerFrom, emailCaller } from "./caller.ts";

/**
 * The emailed pages (docs/product-principles.md, 5 and Surfaces; docs/api-surface.md, Emailed
 * pages): one server-rendered screen per link with the Case summary, the Evidence, and one form
 * per Outcome, and a form to attach a file when the Requirement asks for documents. No script;
 * every action is a form post; every failure is a page, never JSON. The link names one Actor and
 * one Assignment, so the Project, the Case, and the Requirement come from the link and never from
 * the form.
 */
export interface EmailDeps {
  db: Db;
  clock: Clock;
  service: Service;
  publicUrl: string;
}

type Status = 200 | 202 | 400 | 403 | 404 | 409 | 410 | 413 | 422 | 500;

/** A decision or resend form is small; an upload is its file plus the form around it. */
export const EMAIL_FORM_LIMIT = 64 * 1024;
export const EMAIL_UPLOAD_LIMIT = EMAIL_UPLOAD_MAX_BYTES + EMAIL_FORM_LIMIT;
type Markup = ReturnType<typeof html>;

/**
 * The page's links go nowhere but back here, forms post only here, and no other site may frame it
 * to trick a press of an Outcome button.
 */
const policy =
  "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'";
/** A page with the sign-out form: sign-out ends at the identity provider, so form posts may leave. */
const policyWithSignOut = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

const styles = `
*{box-sizing:border-box}
body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:32rem;padding:16px;color:#1a1a1a;background:#fff}
header p{margin:0}
h1{font-size:1.25rem;line-height:1.3;margin:.75rem 0 .25rem}
h2{font-size:1.05rem;margin:1.25rem 0 .25rem}
p{margin:.25rem 0}
a{color:#1f4fd6}
.muted{color:#555}
dl{margin:.5rem 0}
dt{font-size:.9rem;color:#555}
dd{margin:0 0 .5rem;overflow-wrap:anywhere}
ul{margin:.25rem 0;padding-left:1.25rem}
li{overflow-wrap:anywhere}
form{margin:.75rem 0;padding:.75rem;border:1px solid #ccc;border-radius:.5rem}
label{display:block;font-size:.95rem;margin-bottom:.25rem}
textarea{display:block;width:100%;min-height:3rem;font:inherit;padding:.5rem;border:1px solid #999;border-radius:.375rem}
input[type=text],select{display:block;width:100%;font:inherit;padding:.5rem;border:1px solid #999;border-radius:.375rem;margin-bottom:.5rem;background:#fff}
input[type=file]{display:block;width:100%;font:inherit;margin-bottom:.5rem}
button{display:block;width:100%;margin-top:.5rem;padding:.75rem;font:inherit;font-weight:600;border:0;border-radius:.375rem;background:#333;color:#fff}
button.primary{background:#1f4fd6}
.overdue{color:#a40000;font-weight:600}
.alert{margin:.75rem 0;padding:.75rem;border-left:4px solid #a40000;background:#fdf0f0}
.done{margin:.75rem 0;padding:.75rem;border-left:4px solid #1a7f37;background:#effaf1}
footer{margin-top:1.5rem;font-size:.9rem;color:#555}
`;

/** Every emailed page: small, no script, phone first. */
function shell(c: Context, status: Status, title: string, body: Markup, signOut = false) {
  if (signOut) c.header("Content-Security-Policy", policyWithSignOut);
  return c.html(
    html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${title}</title><style>${styles}</style></head>
<body>${body}</body></html>`,
    status,
  );
}

/** A page with one heading and one or more sentences. */
function notice(c: Context, status: Status, title: string, ...lines: (string | Markup)[]) {
  return shell(c, status, title, html`<h1>${title}</h1>${lines.map((l) => html`<p>${l}</p>`)}`);
}

const base = (secret: string) => `/email/${secret}`;

function resendForm(secret: string) {
  return html`<form method="post" action="${base(secret)}/resend">
<p>If this still needs you, we can send a new link to the address we have for you.</p>
<button type="submit">Send me a new link</button>
</form>`;
}

/** The page for a link that does not open: 404 when unknown, 410 with a resend form otherwise. */
function rejectionPage(c: Context, secret: string, reason: LinkRejection, status?: Status) {
  const title = linkRejectionMessages[reason];
  if (reason === "unknown") {
    return notice(c, status ?? 404, title, "Check that you opened the whole link from the email.");
  }
  return shell(c, status ?? 410, title, html`<h1>${title}</h1>${resendForm(secret)}`);
}

/** The page for a decision that needs the recipient's own sign-in on this browser. */
function signInPage(
  c: Context,
  status: Status,
  view: { recipient: string; signedInAs?: string; href: string },
) {
  if (view.signedInAs) {
    return shell(
      c,
      status,
      "Signed in as someone else",
      html`<h1>Signed in as someone else</h1>
<p>You are signed in as ${view.signedInAs}. This request is for ${view.recipient}.</p>
<form method="post" action="/auth/sign-out"><button type="submit">Sign out</button></form>`,
      true,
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

interface Typed {
  outcome?: string;
  rationale?: string;
  refusal?: string;
  /** Why the file was not attached. */
  uploadRefusal?: string;
  /** What was just done: "Attached Laptop quote." */
  done?: string;
}

const megabytes = (bytes: number) => `${Math.floor(bytes / (1024 * 1024))} MB`;
const fileTooLarge = `The file is larger than ${megabytes(EMAIL_UPLOAD_MAX_BYTES)}. Nothing was attached.`;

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
      ? html`<p class="alert">You are signed in as ${other}. This request is for ${view.recipient.name}.</p>
<form method="post" action="/auth/sign-out"><button type="submit">Sign out</button></form>`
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

function landingPage(
  c: Context,
  status: Status,
  secret: string,
  view: LandingView,
  typed: Typed = {},
  signedInName?: string,
) {
  const r = view.requirement;
  const blocked = view.signIn.required && !view.signIn.satisfied;
  const signOut = blocked && Boolean(view.signIn.wrongActorName ?? signedInName);
  const title = `${view.case.processName}, Case ${view.case.number}`;
  // The engine's explanation already says who it waits on and when it is due; the sentences for
  // missing Evidence are listed on their own below it, so they are not repeated here.
  const explained = r.missing
    .reduce((text, m) => text.replace(m, ""), r.explanation)
    .replace(/\s+/g, " ")
    .trim();
  return shell(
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
${explained ? html`<p>${explained}${r.overdue ? html` <span class="overdue">Overdue</span>` : ""}</p>` : ""}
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
    signOut,
  );
}

/** The fields a decision form sends; a repeated `evidence_id` arrives as a list. */
async function formFields(c: Context) {
  const body = await c.req.parseBody({ all: true });
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : v === undefined ? [] : [v]).filter(
      (x): x is string => typeof x === "string" && x !== "",
    );
  return {
    outcome: text(body.outcome)?.trim() ?? "",
    rationale: text(body.rationale) ?? "",
    evidenceIds: list(body.evidence_id),
  };
}

/**
 * The part of the `decide` answer the page reads: the Case's number and the evaluation, whose
 * shape is the registry's own (`Evaluation` in the schemas package).
 */
const Decided = z.object({
  case: z.object({ number: z.number().int() }),
  evaluation: Evaluation.pick({ requirements: true }),
});

export function bindEmail(app: Hono<Env>, deps: EmailDeps): void {
  const { service } = deps;
  const email = new Hono();

  email.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    // `same-origin` keeps the secret path out of other sites' logs and still lets a browser without
    // Fetch Metadata send the Origin a same-origin form post needs to pass the csrf check.
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Robots-Tag", "noindex");
    c.header("Content-Security-Policy", policy);
    c.header("X-Content-Type-Options", "nosniff");
    await next();
  });
  // Form posts must come from the public origin, as on /api and /auth.
  email.use("*", csrf({ origin: new URL(deps.publicUrl).origin }));
  // Errors thrown here, including the csrf refusal above, are pages too.
  email.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 403) {
      return notice(
        c,
        403,
        "Nothing was recorded",
        "This form was sent from another site, so nothing was recorded.",
      );
    }
    if (isServiceError(error, "conflict")) {
      return notice(c, 409, linkRejectionMessages.used, "Nothing else was recorded.");
    }
    console.error(c.get("requestId"), error);
    return notice(c, 500, "Something went wrong", "Something went wrong. Nothing was recorded.");
  });

  const formLimit = bodyLimit({
    maxSize: EMAIL_FORM_LIMIT,
    onError: (c) =>
      notice(c, 413, "The form is too large", "Nothing was recorded. It can be up to 64 KB."),
  });
  // A file too large for the request is refused on the page itself, which the link still opens.
  const uploadLimit = bodyLimit({
    maxSize: EMAIL_UPLOAD_LIMIT,
    onError: (c) => uploadRefused(c, 413, fileTooLarge),
  });

  /** The link, or the page saying why it does not open, with the rejection audited. */
  const open = async (
    c: Context,
    secret: string,
    usedStatus: Status = 410,
  ): Promise<{ link: ResolvedLink } | { page: Response }> => {
    const resolved = await service.resolveMagicLink(secret);
    if (resolved.ok) return { link: resolved.link };
    if (resolved.organizationId) {
      await service.recordLinkRejection({
        organizationId: resolved.organizationId,
        reason: resolved.reason,
        ...(resolved.linkId ? { linkId: resolved.linkId } : {}),
        ...(resolved.actorId ? { actorId: resolved.actorId } : {}),
      });
    }
    const status = resolved.reason === "used" ? usedStatus : undefined;
    return { page: await rejectionPage(c, secret, resolved.reason, status) };
  };

  const signedInName = (link: ResolvedLink, signedIn: Caller | null) =>
    signedIn && signedIn.actor.id !== link.actor.id ? signedIn.actor.displayName : undefined;

  /**
   * The emailed page again, with why the file was not attached above the upload form
   * (docs/product-principles.md, 5: one screen). The link is opened from the path, so this also
   * answers a request refused before its body was read.
   */
  async function uploadRefused(
    c: Context,
    status: Status,
    reason: string,
    opened?: { link: ResolvedLink; signedIn: Caller | null },
  ): Promise<Response> {
    const secret = c.req.param("link") ?? "";
    let link = opened?.link;
    if (!link) {
      const found = await open(c, secret, 409);
      if ("page" in found) return found.page;
      link = found.link;
    }
    const signedIn = opened ? opened.signedIn : await callerFrom(c, deps);
    const view = await service.emailLanding(link, secret, signedIn?.actor.id);
    return landingPage(
      c,
      status,
      secret,
      view,
      { uploadRefusal: reason },
      signedInName(link, signedIn),
    );
  }

  email.get("/:link", async (c) => {
    const secret = c.req.param("link");
    const opened = await open(c, secret);
    if ("page" in opened) return opened.page;
    const { link } = opened;
    const signedIn = await callerFrom(c, deps);
    const view = await service.emailLanding(link, secret, signedIn?.actor.id);
    if (view.signIn.required && !view.signIn.satisfied) {
      await service.recordLinkRejection({
        organizationId: link.organization.id,
        reason: signedIn ? "wrong_actor" : "sign_in_required",
        linkId: link.id,
        actorId: link.actor.id,
      });
    }
    return landingPage(c, 200, secret, view, {}, signedInName(link, signedIn));
  });

  email.post("/:link/decide", formLimit, async (c) => {
    const secret = c.req.param("link");
    const opened = await open(c, secret, 409);
    if ("page" in opened) return opened.page;
    const { link } = opened;
    const fields = await formFields(c);
    if (!fields.outcome) {
      return notice(
        c,
        400,
        "Choose an outcome",
        "Nothing was recorded. Go back and press one of the buttons.",
      );
    }
    const signedIn = await callerFrom(c, deps);
    const rationale = fields.rationale.trim();
    try {
      const result = await service.execute("decide", emailCaller(link, signedIn), {
        project_id: link.projectId,
        case_id: link.caseId,
        requirement_id: link.requirementId,
        outcome: fields.outcome,
        ...(rationale ? { rationale } : {}),
        evidence_ids: fields.evidenceIds,
      });
      const body = Decided.parse(result.body);
      const requirement =
        body.evaluation.requirements.find((r) => r.id === link.requirementId)?.name ??
        link.requirementId;
      return notice(
        c,
        200,
        `Recorded: ${fields.outcome} on ${requirement} for Case ${body.case.number}.`,
        "Thank you. You can close this page.",
      );
    } catch (error) {
      if (!isServiceError(error)) throw error;
      const rejection = error.details.link_rejection as LinkRejection | undefined;
      if (error.code === "conflict") {
        return notice(c, 409, linkRejectionMessages.used, "Nothing else was recorded.");
      }
      if (rejection === "sign_in_required" || rejection === "wrong_actor") {
        const view = await service.emailLanding(link, secret, signedIn?.actor.id);
        return signInPage(c, 403, {
          recipient: link.actor.displayName,
          ...(rejection === "wrong_actor"
            ? { signedInAs: signedIn?.actor.displayName ?? "someone else" }
            : {}),
          href: view.signIn.href,
        });
      }
      if (rejection) return rejectionPage(c, secret, rejection);
      if (error.code === "refused") {
        const view = await service.emailLanding(link, secret, signedIn?.actor.id);
        return landingPage(
          c,
          422,
          secret,
          view,
          { outcome: fields.outcome, rationale: fields.rationale, refusal: error.message },
          signedInName(link, signedIn),
        );
      }
      const status = ([400, 403, 404] as const).find((s) => s === error.status) ?? 500;
      if (status === 500) throw error;
      return notice(c, status, "Nothing was recorded", error.message);
    }
  });

  email.post("/:link/resend", formLimit, async (c) => {
    await service.resendMagicLink(c.req.param("link"));
    return notice(
      c,
      202,
      "Check your email",
      "If this still needs you, a new link is on its way to the address we have for you.",
    );
  });

  /**
   * Attaches a file the Requirement asks for (docs/api-surface.md, Emailed pages). The link stays
   * unused, so the page comes back with the file listed and the Outcome forms still there.
   */
  email.post("/:link/evidence", uploadLimit, async (c) => {
    const secret = c.req.param("link");
    const opened = await open(c, secret, 409);
    if ("page" in opened) return opened.page;
    const { link } = opened;
    const body = await c.req.parseBody();
    const file = body.file;
    const signedIn = await callerFrom(c, deps);
    if (!(file instanceof File) || file.size === 0) {
      return uploadRefused(c, 400, "Choose a file to attach. Nothing was attached.", {
        link,
        signedIn,
      });
    }
    if (file.size > EMAIL_UPLOAD_MAX_BYTES) {
      return uploadRefused(c, 413, fileTooLarge, { link, signedIn });
    }
    const slug = typeof body.document_type_slug === "string" ? body.document_type_slug : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    try {
      const attached = await service.emailAttachEvidence(link, {
        ...(signedIn ? { signedInAs: signedIn.actor.id } : {}),
        file: {
          body: file.stream(),
          contentType: file.type,
          sizeBytes: file.size,
          originalName: file.name,
        },
        documentTypeSlug: slug,
        ...(name ? { name } : {}),
      });
      const view = await service.emailLanding(link, secret, signedIn?.actor.id);
      return landingPage(
        c,
        200,
        secret,
        view,
        { done: `Attached ${attached.name}.` },
        signedInName(link, signedIn),
      );
    } catch (error) {
      if (!isServiceError(error)) throw error;
      const rejection = error.details.link_rejection as LinkRejection | undefined;
      if (error.code === "conflict") {
        return notice(c, 409, linkRejectionMessages.used, "Nothing was attached.");
      }
      if (rejection === "sign_in_required" || rejection === "wrong_actor") {
        const view = await service.emailLanding(link, secret, signedIn?.actor.id);
        return signInPage(c, 403, {
          recipient: link.actor.displayName,
          ...(rejection === "wrong_actor"
            ? { signedInAs: signedIn?.actor.displayName ?? "someone else" }
            : {}),
          href: view.signIn.href,
        });
      }
      if (rejection) return rejectionPage(c, secret, rejection);
      if (error.code === "refused") {
        return uploadRefused(c, 422, error.message, { link, signedIn });
      }
      if (error.code === "invalid") {
        const status = error.details.too_large ? 413 : 400;
        return uploadRefused(c, status, `${error.message} Nothing was attached.`, {
          link,
          signedIn,
        });
      }
      const status = ([403, 404] as const).find((s) => s === error.status) ?? 500;
      if (status === 500) throw error;
      return notice(c, status, "Nothing was attached", error.message);
    }
  });

  email.get("/:link/evidence/:evidence", async (c) => {
    const secret = c.req.param("link");
    const opened = await open(c, secret);
    if ("page" in opened) return opened.page;
    const url = await service.emailEvidenceUrl(opened.link, c.req.param("evidence"));
    if (!url) return notice(c, 404, "That file was not found", "It may have been replaced.");
    return c.redirect(url, 302);
  });

  app.route("/email", email);
}
