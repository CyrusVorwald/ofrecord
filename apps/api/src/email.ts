import { explanationWithDue, isPending } from "@ofrecord/engine";
import { CaseDetail, DecisionRow, Evaluation } from "@ofrecord/schemas";
import { EMAIL_UPLOAD_MAX_BYTES } from "@ofrecord/schemas/limits";
import {
  fileSizeText,
  fileTooLarge,
  isServiceError,
  type LinkRejection,
  linkRejectionMessages,
  type ResolvedLink,
  type Service,
  type ServiceError,
} from "@ofrecord/service";
import { type Context, type Env, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { type Caller, callerFrom, emailCaller } from "./caller.ts";
import { decidedPage, landingPage, rejectionPage, signInPage, type Typed } from "./email-pages.ts";
import { notice, type PageStatus, pageHeaders, pagePolicy } from "./pages.ts";

/**
 * The emailed pages (docs/product-principles.md, 5 and Surfaces; docs/api-surface.md, Emailed
 * pages): one server-rendered screen per link with the Case summary, the Evidence, the comments
 * and a form to add one, one decision form with a button per Outcome, and a form to add a file
 * when the Requirement asks for documents. No script; every action is a form post; every failure is a page, never JSON. The link names one Actor and
 * one Assignment, so the Project, the Case, and the Requirement come from the link and never from
 * the form.
 */
export interface EmailDeps {
  service: Service;
  publicUrl: string;
}

/**
 * A decision or resend form is small; a comment is up to 10,000 characters, each up to four bytes
 * and more once form-encoded; an upload is its file plus the form around it.
 */
const EMAIL_FORM_LIMIT = 64 * 1024;
const EMAIL_COMMENT_LIMIT = 256 * 1024;
const EMAIL_UPLOAD_LIMIT = EMAIL_UPLOAD_MAX_BYTES + EMAIL_FORM_LIMIT;

/** A refusal a form shows above its field, with the page's status; none for any other failure. */
function fieldRefusal(error: ServiceError): { status: PageStatus; problem: string } | undefined {
  if (error.code !== "invalid" && error.code !== "refused") return undefined;
  const issues = error.details.issues as { message: string }[] | undefined;
  const problem = issues?.map((i) => i.message).join(" ") ?? error.message;
  return { status: error.code === "refused" ? 422 : error.details.too_large ? 413 : 400, problem };
}

/**
 * The fields a decision form sends; a repeated `evidence_id`, the items the page showed, arrives as
 * a list. A body that cannot be read is an empty form.
 */
async function formFields(c: Context) {
  const body = await c.req.parseBody({ all: true }).catch(() => ({}) as Record<string, undefined>);
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : v === undefined ? [] : [v]).filter((x) => typeof x === "string");
  return {
    outcome: text(body.outcome)?.trim() ?? "",
    rationale: text(body.rationale) ?? "",
    evidenceIds: list(body.evidence_id),
  };
}

/**
 * The part of the `decide` answer the page after a decision reads, in the registry's own shapes:
 * the entry it recorded, the Decisions, the facts, and the evaluation, addressed to the caller.
 */
const Decided = z.object({
  history_id: z.string(),
  decisions: z.array(DecisionRow.pick({ history_id: true, occurred_at: true })),
  facts: CaseDetail.shape.facts,
  evaluation: Evaluation.pick({ requirements: true, blockers: true, ended: true }),
});

export function bindEmail(app: Hono<Env>, deps: EmailDeps): void {
  const { service } = deps;
  const email = new Hono();

  // Every response here, a redirect as much as a page, carries the pages' headers.
  email.use("*", async (c, next) => {
    pageHeaders(c, pagePolicy);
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
    console.error(c.get("requestId"), error);
    return notice(c, 500, "Something went wrong", "Something went wrong. Nothing was recorded.");
  });

  /** A body past `maxSize` is a page saying nothing was `done` and what the form takes. */
  const limit = (maxSize: number, title: string, done: string) =>
    bodyLimit({
      maxSize,
      onError: (c) =>
        notice(c, 413, title, `Nothing was ${done}. It can be up to ${fileSizeText(maxSize)}.`),
    });
  const formLimit = limit(EMAIL_FORM_LIMIT, "The form is too large", "recorded");
  const commentLimit = limit(EMAIL_COMMENT_LIMIT, "The comment is too large", "posted");
  // A file too large for the request is refused on the page itself, which the link still opens.
  const uploadLimit = bodyLimit({
    maxSize: EMAIL_UPLOAD_LIMIT,
    onError: (c) => uploadRefused(c, 413, fileTooLarge(EMAIL_UPLOAD_MAX_BYTES).message),
  });

  /** The link, or the page saying why it does not open, with the rejection audited. */
  const open = async (
    c: Context,
    secret: string,
    usedPageStatus: PageStatus = 410,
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
    const status = resolved.reason === "used" ? usedPageStatus : undefined;
    const shown = await service.emailRejectedLink(resolved);
    return { page: await rejectionPage(c, secret, resolved.reason, status, shown) };
  };

  /** The link a form posts through, named by the path, or the page saying why it does not open. */
  const posted = async (c: Context) => {
    const secret = c.req.param("link") ?? "";
    const opened = await open(c, secret, 409);
    return "page" in opened ? opened : { secret, link: opened.link };
  };

  const signedInName = (link: ResolvedLink, signedIn: Caller | null) =>
    signedIn && signedIn.actor.id !== link.actor.id ? signedIn.actor.displayName : undefined;

  /**
   * The page for a decision or an added file the link itself refused: another post used it first,
   * it needs the recipient's own sign-in on this browser, or it no longer opens. Nothing for any
   * other failure, which the caller answers. `nothing` says what was not done.
   */
  async function linkFailurePage(
    c: Context,
    failure: {
      secret: string;
      link: ResolvedLink;
      signedIn: Caller | null;
      error: ServiceError;
      nothing: string;
    },
  ): Promise<Response | undefined> {
    const { secret, link, signedIn, error } = failure;
    const rejection = error.details.link_rejection as LinkRejection | undefined;
    if (error.code === "conflict") {
      return notice(c, 409, linkRejectionMessages.used, failure.nothing);
    }
    if (rejection === "sign_in_required" || rejection === "wrong_actor") {
      const view = await service.emailLanding(link, secret, signedIn?.actor.id);
      return signInPage(c, 403, {
        organization: link.organization.name,
        recipient: link.actor.displayName,
        ...(rejection === "wrong_actor"
          ? { signedInAs: signedIn?.actor.displayName ?? "someone else" }
          : {}),
        href: view.signIn.href,
      });
    }
    if (rejection) return rejectionPage(c, secret, rejection);
    return undefined;
  }

  /**
   * The emailed page again, with why the file was not added above the upload form
   * (docs/product-principles.md, 5: one screen). The link is opened from the path, so this also
   * answers a request refused before its body was read.
   */
  async function uploadRefused(
    c: Context,
    status: PageStatus,
    reason: string,
    opened?: { link: ResolvedLink; signedIn: Caller | null },
  ): Promise<Response> {
    const secret = c.req.param("link") ?? "";
    let link = opened?.link;
    if (!link) {
      const found = await posted(c);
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
    const done = c.req.query("done");
    const typed: Typed = done === "comment" || done === "file" ? { done } : {};
    return landingPage(c, 200, secret, view, typed, signedInName(link, signedIn));
  });

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  email.post("/:link/decide", formLimit, async (c) => {
    const at = await posted(c);
    if ("page" in at) return at.page;
    const { secret, link } = at;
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
    let result: Awaited<ReturnType<Service["execute"]>>;
    try {
      result = await service.execute("decide", emailCaller(link, signedIn), {
        project_id: link.projectId,
        case_id: link.caseId,
        requirement_id: link.requirementId,
        outcome: fields.outcome,
        ...(rationale ? { rationale } : {}),
        ...(fields.evidenceIds.length ? { evidence_ids: fields.evidenceIds } : {}),
      });
    } catch (error) {
      if (!isServiceError(error)) throw error;
      const failed = await linkFailurePage(c, {
        secret,
        link,
        signedIn,
        error,
        nothing: "Nothing else was recorded.",
      });
      if (failed) return failed;
      if (error.code === "refused") {
        const view = await service.emailLanding(link, secret, signedIn?.actor.id);
        return landingPage(
          c,
          422,
          secret,
          view,
          {
            rationale: fields.rationale,
            refusal: {
              code: (error.details.refusal as { code?: string } | undefined)?.code ?? "",
              message: error.message,
            },
          },
          signedInName(link, signedIn),
        );
      }
      const status = ([400, 403, 404] as const).find((s) => s === error.status) ?? 500;
      if (status === 500) throw error;
      return notice(c, status, "Nothing was recorded", error.message);
    }
    // The decision is recorded: a page that cannot be shown must not say it was not.
    try {
      const body = Decided.parse(result.body);
      const at = body.decisions.find((d) => d.history_id === body.history_id)?.occurred_at;
      if (!at) throw new Error("The recorded decision has no time.");
      const shown = await service.emailUsedLink({
        organizationId: link.organization.id,
        actorId: link.actor.id,
        assignmentId: link.assignmentId,
        at: new Date(at),
      });
      if (!shown?.decided) throw new Error("The recorded decision is not readable.");
      const { evaluation } = body;
      const next = evaluation.ended
        ? { ended: evaluation.blockers[0] ?? "", open: [] }
        : {
            open: evaluation.requirements
              .filter((r) => isPending(r.status))
              .map((r) => ({ name: r.name, explanation: explanationWithDue(r) })),
          };
      // A Return's sentence already carries the reason, so the page says it once.
      const oneLine = (text: string) => text.replace(/\s+/g, " ");
      const said = oneLine([next.ended, ...next.open.map((r) => r.explanation)].join(" "));
      return decidedPage(c, {
        organization: link.organization.name,
        recipient: link.actor.displayName,
        case: shown.case,
        decided: shown.decided,
        next,
        ...(rationale && !said.includes(oneLine(rationale)) ? { rationale } : {}),
        facts: body.facts.map((f) => ({ label: f.label, value: f.text })),
      });
    } catch (error) {
      console.error(c.get("requestId"), error);
      return notice(
        c,
        200,
        "Your decision was recorded",
        "Your decision was recorded. This page could not be shown.",
      );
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
   * Adds a file the Requirement asks for (docs/api-surface.md, Emailed pages), then sends the
   * browser to the page, with the file listed and the decision form still there.
   */
  email.post("/:link/evidence", uploadLimit, async (c) => {
    const at = await posted(c);
    if ("page" in at) return at.page;
    const { secret, link } = at;
    const body = await c.req.parseBody().catch(() => ({}) as Record<string, undefined>);
    const file = body.file;
    const signedIn = await callerFrom(c, deps);
    if (!(file instanceof File) || file.size === 0) {
      return uploadRefused(c, 400, "Choose a file to add.", {
        link,
        signedIn,
      });
    }
    const slug = typeof body.document_type_slug === "string" ? body.document_type_slug : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    try {
      await service.emailAddEvidence(link, {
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
    } catch (error) {
      return formRefused(
        c,
        { secret, link, signedIn, nothing: "Nothing was added" },
        error,
        (p) => ({
          uploadRefusal: p,
        }),
      );
    }
    return c.redirect(`/email/${secret}?done=file#upload`, 303);
  });

  /**
   * Why a form's post was not recorded, as a page: the link's own refusal, or the emailed page
   * again with the problem where the form shows it. Throws what is not the reader's to act on.
   */
  async function formRefused(
    c: Context,
    failure: { secret: string; link: ResolvedLink; signedIn: Caller | null; nothing: string },
    error: unknown,
    typed: (problem: string) => Typed,
  ): Promise<Response> {
    if (!isServiceError(error)) throw error;
    const { secret, link, signedIn, nothing } = failure;
    const failed = await linkFailurePage(c, { ...failure, error, nothing: `${nothing}.` });
    if (failed) return failed;
    const shown = fieldRefusal(error);
    if (shown) {
      const view = await service.emailLanding(link, secret, signedIn?.actor.id);
      return landingPage(
        c,
        shown.status,
        secret,
        view,
        typed(shown.problem),
        signedInName(link, signedIn),
      );
    }
    if (error.status !== 403 && error.status !== 404) throw error;
    return notice(c, error.status, nothing, error.message);
  }

  /**
   * Posts a comment on the case (docs/api-surface.md, Emailed pages), then sends the browser to the
   * page, so a reload posts nothing twice; the link stays unused.
   */
  email.post("/:link/comment", commentLimit, async (c) => {
    const at = await posted(c);
    if ("page" in at) return at.page;
    const { secret, link } = at;
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, undefined>);
    // A form sends each line break as CRLF, which the field's `maxlength` counts as one.
    const text = (typeof form.body === "string" ? form.body : "").replace(/\r\n?/g, "\n");
    const signedIn = await callerFrom(c, deps);
    try {
      await service.emailComment(link, {
        ...(signedIn ? { signedInAs: signedIn.actor.id } : {}),
        body: text,
      });
    } catch (error) {
      return formRefused(
        c,
        { secret, link, signedIn, nothing: "Nothing was posted" },
        error,
        (problem) => ({
          comment: { text, problem },
        }),
      );
    }
    return c.redirect(`/email/${secret}?done=comment#comment`, 303);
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
