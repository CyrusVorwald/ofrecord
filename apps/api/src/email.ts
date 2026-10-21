import {
  EMAIL_COMMENT_LIMIT,
  EMAIL_UPLOAD_LIMIT,
  EMAIL_UPLOAD_MAX_BYTES,
  FORM_BODY_LIMIT,
} from "@ofrecord/schemas/limits";
import {
  fileSizeText,
  fileTooLarge,
  isServiceError,
  type LinkRejection,
  linkRejectionMessages,
  type ParticipantView,
  type ResolvedLink,
  type Service,
  type ServiceError,
} from "@ofrecord/service";
import { type Context, type Env, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { type Caller, callerFrom, emailCaller } from "./caller.ts";
import {
  decidedPage,
  type GivenReason,
  landingPage,
  participantDonePage,
  participantPage,
  rejectionPage,
  signInPage,
  type Typed,
} from "./email-pages.ts";
import { notice, type PageStatus } from "./pages.ts";

/**
 * The emailed pages (docs/product-principles.md, 5 and Surfaces; docs/api-surface.md, Emailed
 * pages): one server-rendered screen per link with the Case summary, the Evidence, the comments
 * and a form to add one, one decision form with a button per Outcome, and a form to add a file
 * when the Requirement asks for documents. No script; every action is a form post; every failure
 * is a page, never JSON. The link names one Actor and one Assignment, so the Project, the Case,
 * and the Requirement come from the link and never from the form.
 */
export interface EmailDeps {
  service: Service;
  /** The origin check every other path takes (app.ts), applied here so its refusal is a page. */
  sameSite: MiddlewareHandler;
}

/** The link a request's path names, opened, and who is signed in on this browser. */
interface Opened {
  secret: string;
  link: ResolvedLink;
  signedIn: Caller | null;
}

/** A refusal a form shows above its field, with the page's status; none for any other failure. */
function fieldRefusal(error: ServiceError): { status: PageStatus; problem: string } | undefined {
  if (error.code !== "invalid" && error.code !== "refused") return undefined;
  const issues = error.details.issues as { message: string }[] | undefined;
  const problem = issues?.map((i) => i.message).join(" ") ?? error.message;
  return { status: error.code === "refused" ? 422 : error.details.too_large ? 413 : 400, problem };
}

/** The posted form; a body that cannot be read is an empty form. */
const formOf = (c: Context, options?: { all: true }) =>
  c.req.parseBody(options).catch(() => ({}) as Record<string, undefined>);

/**
 * The fields a decision form sends: with a file chosen, the file and what it is, as the evidence
 * path takes them; a repeated `evidence_id`, the items the page showed, arrives as a list. A held Check's group sends `reason_kind_<run>` when a reason is chosen and `reason_<run>`.
 * Each ask ticked sends `asks`, what it is about and the Outcomes it belongs to.
 */
async function formFields(c: Context) {
  const body = await formOf(c, { all: true });
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : v === undefined ? [] : [v]).filter((x) => typeof x === "string");
  const runIds = new Set(
    Object.keys(body).flatMap((k) => /^reason_(?:kind_)?([0-9a-f-]{36})$/.exec(k)?.[1] ?? []),
  );
  const file = [body.file].flat()[0];
  return {
    outcome: text(body.outcome)?.trim() ?? "",
    /** The file chosen on a page that takes one; none when nothing was chosen. */
    file: file instanceof File && file.size > 0 ? file : undefined,
    documentTypeSlug: text(body.document_type_slug) ?? "",
    name: text(body.name)?.trim() ?? "",
    rationale: text(body.rationale) ?? "",
    conditionText: text(body.condition_text) ?? "",
    evidenceIds: list(body.evidence_id),
    asks: list(body.asks),
    reasons: [...runIds].map((runId): GivenReason => {
      const kind = text(body[`reason_kind_${runId}`]);
      return { runId, ...(kind ? { kind } : {}), reason: text(body[`reason_${runId}`]) ?? "" };
    }),
  };
}

type DecisionFields = Awaited<ReturnType<typeof formFields>>;

/** The reasons chosen past held Checks; the service keeps them only on a submit. */
const reasonsSent = (fields: DecisionFields) =>
  fields.reasons.flatMap((r) =>
    r.kind ? [{ check_run_id: r.runId, reason_kind: r.kind, reason: r.reason }] : [],
  );

/** An ask ticked, as posted; one that does not parse belongs to no Outcome. */
const tickOf = (posted: string): { about?: unknown; outcomes?: unknown } => {
  try {
    return JSON.parse(posted) ?? {};
  } catch {
    return {};
  }
};

/** The asks ticked, named by hand, that belong to the Outcome pressed; any other is dropped. */
const asksSent = (fields: DecisionFields) =>
  fields.asks.flatMap((posted) => {
    const { about, outcomes } = tickOf(posted);
    return Array.isArray(outcomes) && outcomes.includes(fields.outcome)
      ? [{ about, origin: "named" }]
      : [];
  });

/** The decision the form posts, on the link's own Requirement. */
function decideBody(link: ResolvedLink, fields: DecisionFields, overrides: unknown[]) {
  const rationale = fields.rationale.trim();
  const condition = fields.conditionText.trim();
  const asks = asksSent(fields);
  return {
    project_id: link.projectId,
    case_id: link.caseId,
    requirement_id: link.requirementId,
    outcome: fields.outcome,
    ...(rationale ? { rationale } : {}),
    ...(condition ? { condition_text: condition } : {}),
    ...(fields.evidenceIds.length ? { evidence_ids: fields.evidenceIds } : {}),
    ...(overrides.length ? { check_overrides: overrides } : {}),
    ...(asks.length ? { asks } : {}),
  };
}

/**
 * What a refused decision shows again: the reason typed and why; and for a submit the Checks held,
 * the reasons given, with each problem beside its field in place of the alert.
 */
function refusedDecision(
  fields: DecisionFields,
  sent: { check_run_id: string }[],
  message: string,
  error: ServiceError,
): Typed {
  const code = (error.details.refusal as { code?: string } | undefined)?.code ?? "";
  const issues = (error.details.issues as { path: unknown[]; message: string }[] | undefined) ?? [];
  const problems: Record<string, string> = {};
  const asked = issues.filter((i) => i.path[0] === "asks").map((i) => i.message);
  // The issues no reason's field or the asks show stay above the form.
  const rest: string[] = [];
  for (const i of issues.filter((x) => x.path[0] !== "asks")) {
    const runId = i.path[0] === "check_overrides" ? sent[Number(i.path[1])]?.check_run_id : null;
    if (runId) problems[runId] = i.message;
    else rest.push(i.message);
  }
  const shown = issues.length ? rest.join(" ") : message;
  const held =
    rest.length + asked.length < issues.length || code === "check-held" || code === "check-stale";
  return {
    rationale: fields.rationale,
    conditionText: fields.conditionText,
    asks: { given: fields.asks, ...(asked.length ? { problem: asked.join(" ") } : {}) },
    ...(shown ? { refusal: { code, message: shown } } : {}),
    ...(held ? { checks: { given: fields.reasons, problems } } : {}),
  };
}

/** Whether the link is an External Participant's, whose pages are their own (2). */
const participating = ({ link }: Opened) => link.actor.kind === "external_participant";

const signedInName = ({ link, signedIn }: Opened) =>
  signedIn && signedIn.actor.id !== link.actor.id ? signedIn.actor.displayName : undefined;

export function bindEmail(app: Hono<Env>, deps: EmailDeps): void {
  const { service } = deps;
  const email = new Hono();

  email.use("*", deps.sameSite);
  // Errors thrown here, including the origin check's refusal, are pages too.
  email.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 403) {
      return notice(c, 403, "Nothing was recorded", "This form was sent from another site.");
    }
    console.error(c.get("requestId"), error);
    return notice(c, 500, "Something went wrong", "Nothing was recorded. Try again later.");
  });

  /** A body past `maxSize` is a page saying nothing was `done` and what the form takes. */
  const limit = (maxSize: number, title: string, done: string) =>
    bodyLimit({
      maxSize,
      onError: (c) =>
        notice(c, 413, title, `Nothing was ${done}. It can be up to ${fileSizeText(maxSize)}.`),
    });
  const formLimit = limit(FORM_BODY_LIMIT, "The form is too large", "recorded");
  const commentLimit = limit(EMAIL_COMMENT_LIMIT, "The comment is too large", "posted");
  // A file too large for the request is refused on the page itself, which the link still opens.
  const uploadLimit = bodyLimit({
    maxSize: EMAIL_UPLOAD_LIMIT,
    onError: async (c) => {
      const o = await opened(c);
      return "page" in o
        ? o.page
        : again(c, 413, o, { uploadRefusal: fileTooLarge(EMAIL_UPLOAD_MAX_BYTES).message });
    },
  });

  /**
   * The link the path names, or the page saying why it does not open, with the rejection audited.
   * A used link is gone (410) to a page request, and to a post it lost to an earlier one (409).
   */
  const opened = async (c: Context): Promise<Opened | { page: Response }> => {
    const secret = c.req.param("link") ?? "";
    const resolved = await service.resolveMagicLink(secret);
    if (resolved.ok) return { secret, link: resolved.link, signedIn: await callerFrom(c, deps) };
    if (resolved.organizationId) {
      await service.recordLinkRejection({ ...resolved, organizationId: resolved.organizationId });
    }
    const used = resolved.reason === "used" ? (c.req.method === "GET" ? 410 : 409) : undefined;
    const shown = await service.emailRejectedLink(resolved);
    return { page: await rejectionPage(c, secret, resolved.reason, used, shown) };
  };

  /**
   * The emailed page again, with what the post left to show (docs/product-principles.md, 5: one
   * screen); an External Participant's is their own, which names no one signed in here (2).
   */
  const again = async (c: Context, status: PageStatus, o: Opened, typed: Typed) =>
    participating(o)
      ? participantPage(c, status, o.secret, await service.participantView(o.link), typed)
      : landingPage(
          c,
          status,
          o.secret,
          await service.emailLanding(o.link, o.secret, o.signedIn?.actor.id),
          typed,
          signedInName(o),
        );

  /**
   * The page for a post the link itself refused: another post used it first, it needs the
   * recipient's own sign-in on this browser, or it no longer opens. Nothing for any other failure.
   * `nothing` says what was not done.
   */
  async function linkFailurePage(c: Context, o: Opened, error: ServiceError, nothing: string) {
    const rejection = error.details.link_rejection as LinkRejection | undefined;
    if (error.code === "conflict") return notice(c, 409, linkRejectionMessages.used, nothing);
    if (rejection === "sign_in_required" || rejection === "wrong_actor") {
      const view = await service.emailLanding(o.link, o.secret, o.signedIn?.actor.id);
      return signInPage(c, 403, {
        organization: o.link.organization.name,
        recipient: o.link.actor.displayName,
        ...(rejection === "wrong_actor" && o.signedIn
          ? { signedInAs: o.signedIn.actor.displayName }
          : {}),
        signIn: view.signIn,
      });
    }
    if (rejection) return rejectionPage(c, o.secret, rejection);
    return undefined;
  }

  /**
   * Why a post was not recorded, as a page: the link's own refusal, the emailed page again with the
   * problem where the form shows it, or a page for a 403 or 404. Throws what is not the reader's to
   * act on.
   */
  async function formRefused(
    c: Context,
    o: Opened,
    nothing: string,
    error: unknown,
    typed: (problem: string, error: ServiceError) => Typed,
  ): Promise<Response> {
    if (!isServiceError(error)) throw error;
    const failed = await linkFailurePage(c, o, error, `${nothing}.`);
    if (failed) return failed;
    const shown = fieldRefusal(error);
    if (shown) return again(c, shown.status, o, typed(shown.problem, error));
    if (error.status !== 403 && error.status !== 404) throw error;
    return notice(c, error.status, nothing, error.message);
  }

  email.get("/:link", async (c) => {
    const o = await opened(c);
    if ("page" in o) return o.page;
    // Its notice arrived: a link never opened by its deadline is reported (docs/api-surface.md).
    await service.markLinkOpened(o.link);
    const done = c.req.query("done");
    const typed: Typed = done === "comment" || done === "file" ? { done } : {};
    // Showing the page records nothing: a mail scanner fetches it too (docs/security.md).
    if (participating(o)) return again(c, 200, o, typed);
    const { secret, link, signedIn } = o;
    const view = await service.emailLanding(link, secret, signedIn?.actor.id);
    if (view.signIn.required && !view.signIn.satisfied) {
      await service.recordLinkRejection({
        organizationId: link.organization.id,
        reason: signedIn ? "wrong_actor" : "sign_in_required",
        linkId: link.id,
        actorId: link.actor.id,
      });
    }
    return landingPage(c, 200, secret, view, typed, signedInName(o));
  });

  /**
   * The link's first open, recorded on the first thing the person does on the page, a post or a
   * file opened, which a mail scanner does not do (docs/audit-package.md, Certificate).
   */
  const interacted = async (c: Context): Promise<Opened | { page: Response }> => {
    const o = await opened(c);
    if (!("page" in o)) await service.emailOpened(o.link);
    return o;
  };

  /**
   * The file a decision form posts with its Outcome, added first under the same link checks, so one
   * press adds the file chosen and decides citing it, in place of any it replaced. Nothing chosen,
   * nothing is added. A file refused is the page again with why at the file and what was typed kept.
   */
  async function addPosted(c: Context, o: Opened, fields: DecisionFields) {
    const { file } = fields;
    if (!file) return { fields };
    try {
      const added = await service.emailAddEvidence(o.link, {
        ...(o.signedIn ? { signedInAs: o.signedIn.actor.id } : {}),
        file: {
          body: file.stream(),
          contentType: file.type,
          sizeBytes: file.size,
          originalName: file.name,
        },
        documentTypeSlug: fields.documentTypeSlug,
        ...(fields.name ? { name: fields.name } : {}),
      });
      const shown = fields.evidenceIds.filter((id) => id !== added.supersedes);
      return { fields: { ...fields, evidenceIds: [...shown, added.evidenceId] }, added: true };
    } catch (error) {
      return {
        page: await formRefused(c, o, "Nothing was recorded", error, (problem) => ({
          uploadRefusal: problem,
          rationale: fields.rationale,
          conditionText: fields.conditionText,
          asks: { given: fields.asks },
        })),
      };
    }
  }

  /** The page after a recorded decision; one that cannot be shown must not say it was not. */
  async function recordedPage(c: Context, link: ResolvedLink, viewed?: ParticipantView) {
    try {
      if (viewed) return participantDonePage(c, viewed);
      const shown = await service.emailUsedLink({
        organizationId: link.organization.id,
        actorId: link.actor.id,
        linkId: link.id,
      });
      if (!shown?.decided || "caseLine" in shown)
        throw new Error("The recorded decision is not readable.");
      return decidedPage(c, {
        ...shown,
        decided: shown.decided,
        organization: link.organization.name,
      });
    } catch (error) {
      console.error(c.get("requestId"), error);
      return notice(c, 200, "Your decision was recorded", "This page could not be shown.");
    }
  }

  email.post("/:link/decide", uploadLimit, async (c) => {
    const o = await interacted(c);
    if ("page" in o) return o.page;
    const { link, signedIn } = o;
    const posted = await formFields(c);
    if (!posted.outcome) {
      return notice(
        c,
        400,
        "Choose an outcome",
        "Nothing was recorded. Go back and press one of the buttons.",
      );
    }
    const withFile = await addPosted(c, o, posted);
    if ("page" in withFile) return withFile.page;
    const { fields } = withFile;
    const overrides = reasonsSent(fields);
    // What the participant's page showed, for the page after: the link is used once this records.
    const viewed = participating(o) ? await service.participantView(link) : undefined;
    try {
      await service.execute(
        "decide",
        emailCaller(link, signedIn),
        decideBody(link, fields, overrides),
      );
    } catch (error) {
      // A file added stays added, and the page says so beside why nothing was recorded.
      return formRefused(c, o, "Nothing was recorded", error, (message, refused) => ({
        ...refusedDecision(fields, overrides, message, refused),
        ...(withFile.added ? { done: "file" as const } : {}),
      }));
    }
    return recordedPage(c, link, viewed);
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
    const o = await interacted(c);
    if ("page" in o) return o.page;
    const { secret, link, signedIn } = o;
    const body = await formOf(c);
    const file = body.file;
    if (!(file instanceof File) || file.size === 0) {
      return again(c, 400, o, { uploadRefusal: "Choose a file to add." });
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
      return formRefused(c, o, "Nothing was added", error, (problem) => ({
        uploadRefusal: problem,
      }));
    }
    return c.redirect(`/email/${secret}?done=file#upload`, 303);
  });

  /**
   * Posts a comment on the case (docs/api-surface.md, Emailed pages), then sends the browser to the
   * page, so a reload posts nothing twice; the link stays unused.
   */
  email.post("/:link/comment", commentLimit, async (c) => {
    const o = await interacted(c);
    if ("page" in o) return o.page;
    const { secret, link, signedIn } = o;
    const form = await formOf(c);
    // A form sends each line break as CRLF, which the field's `maxlength` counts as one.
    const text = (typeof form.body === "string" ? form.body : "").replace(/\r\n?/g, "\n");
    try {
      await service.emailComment(link, {
        ...(signedIn ? { signedInAs: signedIn.actor.id } : {}),
        body: text,
      });
    } catch (error) {
      return formRefused(c, o, "Nothing was posted", error, (problem) => ({
        comment: { text, problem },
      }));
    }
    return c.redirect(`/email/${secret}?done=comment#comment`, 303);
  });

  email.get("/:link/evidence/:evidence", async (c) => {
    const o = await opened(c);
    if ("page" in o) return o.page;
    const url = await service.emailEvidenceUrl(o.link, c.req.param("evidence"));
    if (!url) return notice(c, 404, "That file was not found", "It may have been replaced.");
    return c.redirect(url, 302);
  });

  app.route("/email", email);
}
