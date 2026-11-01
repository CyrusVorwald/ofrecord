import { createHash } from "node:crypto";
import { accessCode, isSatisfying, noticeFooter, stepAside } from "@ofrecord/engine";
import type { KmsPort } from "@ofrecord/ports";
import {
  EMAIL_COMMENT_LIMIT,
  EMAIL_DECISION_LIMIT,
  EMAIL_UPLOAD_LIMIT,
  EMAIL_UPLOAD_MAX_BYTES,
  FORM_BODY_LIMIT,
} from "@ofrecord/schemas/limits";
import {
  type ClosedAsk,
  fileSizeText,
  fileTooLarge,
  isServiceError,
  isStaged,
  type LandingView,
  type LinkRejection,
  linkRejectionMessages,
  type ResolvedLink,
  type Service,
  type ServiceError,
  type StagedFile,
  type TooLargeFile,
  windowLimiter,
} from "@ofrecord/service";
import { type Context, type Env, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { html } from "hono/html";
import { HTTPException } from "hono/http-exception";
import { atMost, UPLOADS_AT_ONCE } from "./at-most.ts";
import { apiErrorOf, type Caller, callerFrom, emailCaller, logFailure, secure } from "./caller.ts";
import { codeProof, type Flash, keepCodeProof, keepFlash, takeFlash } from "./email-flash.ts";
import {
  accessCodePage,
  concernsSeen,
  decidedPage,
  type GivenReason,
  landingPage,
  type ParticipantDone,
  participantDonePage,
  participantPage,
  rejectionPage,
  signInPage,
  type Typed,
} from "./email-pages.ts";
import { readUpload, type UploadRefusal } from "./multipart.ts";
import { heading, isPageStatus, notice, type PageStatus, page } from "./pages.ts";
import * as ui from "./styles/classes.gen.ts";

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
  /** Seals what a post leaves for the page it redirects to (`keepFlash`). */
  kms: KmsPort;
  /** The deployment's public address: HTTPS sends cookies over HTTPS only, prefixed (`cookieAt`). */
  publicUrl: string;
}

/** The link a request's path names, opened, and who is signed in on this browser. */
interface Opened {
  secret: string;
  link: ResolvedLink;
  signedIn: Caller | null;
  /** The access code's proof this browser holds, for a participant's link (wave 7). */
  proof?: string;
}

/** A refusal a form shows above its field, with the page's status; none for any other failure. */
function fieldRefusal(error: ServiceError): { status: PageStatus; problem: string } | undefined {
  if (error.code !== "invalid" && error.code !== "refused") return undefined;
  const issues = error.details.issues as { message: string }[] | undefined;
  const problem = issues?.map((i) => i.message).join(" ") ?? error.message;
  return { status: error.code === "refused" ? 422 : error.details.too_large ? 413 : 400, problem };
}

/**
 * Typed text with its line breaks one newline each: a browser counts a field's `maxlength` with
 * each break as one character and posts it as CRLF, so the server counts as the field did (D-3).
 */
const lines = (typed: string) => typed.replace(/\r\n?/g, "\n");

/**
 * Whether the request only looks at the page: a GET, or a HEAD, which a link scanner sends and Hono
 * answers by the GET's handler with the method kept (quality api D-6).
 */
const viewing = (c: Context) => c.req.method !== "POST";

/** A file a multipart post carried, by its field, stored as it arrived (`readUpload`). */
type PostedFile = { field: string; file: StagedFile | TooLargeFile };

/** A participant's row's file field, `file[<type>]`. */
const FILE_ROW = /^file\[([a-z0-9-]{1,100})\]$/;

/** Whether the post is multipart, as one that carries a file is. */
const multipart = (c: Context) =>
  (c.req.header("content-type") ?? "").startsWith("multipart/form-data");

/** Posts with files read at once in this process, as many as /verify checks at once (D-9). */
const emailedUploads = atMost(UPLOADS_AT_ONCE);

/**
 * Busy, or a dependency away: worth the same post again shortly (RFC 9110, 10.2.3), saying nothing
 * was `done`, as the form's own refusals say it.
 */
const busy = (c: Context, done = "recorded") => {
  c.header("Retry-After", "1");
  return notice(c, 503, "OfRecord is busy", `Nothing was ${done}. Try again in a moment.`);
};

/** The posted form; a body that cannot be read is an empty form. */
const formOf = (c: Context) => c.req.parseBody().catch(() => ({}) as Record<string, undefined>);

/**
 * The fields a decision form sends: with a file chosen, the file (stored as it arrived) and what
 * it is, as the evidence path takes them; a repeated `evidence_id`, the items the page showed, arrives as a list. A held Check's group sends `reason_kind_<run>` when a reason is chosen and `reason_<run>`.
 * Each ask ticked sends `asks`, what it is about and the Outcomes it belongs to.
 */
function fieldsOf(form: FormData, posted: PostedFile[] = []) {
  const at = (name: string) => form.get(name) ?? undefined;
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const list = (name: string) => form.getAll(name).filter((x) => typeof x === "string");
  const names = new Set(form.keys());
  const runIds = new Set(
    [...names].flatMap((k) => /^reason_(?:kind_)?([0-9a-f-]{36})$/.exec(k)?.[1] ?? []),
  );
  const file = posted.find((f) => f.field === "file")?.file;
  // One file per asked document (wave 7, outside slice B): `file[<type>]`, the row's type.
  const rows = posted.flatMap(({ field, file }) => {
    const slug = FILE_ROW.exec(field)?.[1];
    return slug ? [{ documentTypeSlug: slug, file }] : [];
  });
  const documentTypeSlug = text(at("document_type_slug")) ?? "";
  return {
    uploadKey: text(at("upload_key")) ?? "",
    outcome: text(at("outcome"))?.trim() ?? "",
    /** The concerns the person confirmed they saw, by their fingerprint (`concernsSeen`). */
    concernsSeen: text(at("concerns_seen")) ?? "",
    /** The file chosen on a page that takes one, stored as it arrived; none when nothing was chosen. */
    file,
    /** Every file chosen, each with the type of its row, or of the card's "What is it?". */
    files: [...rows, ...(file ? [{ documentTypeSlug, file }] : [])],
    documentTypeSlug,
    name: text(at("name"))?.trim() ?? "",
    rationale: lines(text(at("rationale")) ?? ""),
    conditionText: lines(text(at("condition_text")) ?? ""),
    evidenceIds: list("evidence_id"),
    asks: list("asks"),
    reasons: [...runIds].map((runId): GivenReason => {
      const kind = text(at(`reason_kind_${runId}`));
      return {
        runId,
        ...(kind ? { kind } : {}),
        reason: lines(text(at(`reason_${runId}`)) ?? ""),
      };
    }),
  };
}

/** A form without a file, read whole; small, since only a multipart post carries a file. */
const formFields = async (c: Context) =>
  fieldsOf(await c.req.formData().catch(() => new FormData()));

type DecisionFields = ReturnType<typeof fieldsOf>;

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
  const refused = error.details.refusal as { code?: string; ask?: string } | undefined;
  const code = refused?.code ?? "";
  // Evidence missing is said as what to do, at the file, never the step's "not ready for Submit"
  // (clarity critique, requester): the person adds it there.
  if (code === "evidence-missing" && refused?.ask)
    return {
      rationale: fields.rationale,
      conditionText: fields.conditionText,
      asks: { given: fields.asks },
      uploadRefusal: refused.ask,
    };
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

/** What was typed in the decision's fields, which a page shown again keeps. */
const typedOf = (fields: DecisionFields): Typed => ({
  ...(fields.rationale ? { rationale: fields.rationale } : {}),
  ...(fields.conditionText ? { conditionText: fields.conditionText } : {}),
  ...(fields.asks.length ? { asks: { given: fields.asks } } : {}),
});

/** Whether a refusal is of a file the form posted: its size, its type, or its upload. */
const fileRefusal = (error: ServiceError) => {
  const code = (error.details.refusal as { code?: string } | undefined)?.code;
  return (
    (error.code === "invalid" &&
      (error.details.issues as { path: unknown[] }[] | undefined)?.some(
        (i) => i.path[0] === "size_bytes",
      ) === true) ||
    code === "type-not-needed" ||
    code === "upload-missing"
  );
};

/** Whether the link is an External Participant's, whose pages are their own (2). */
const participating = ({ link }: Opened) => link.actor.kind === "external_participant";

const signedInName = ({ link, signedIn }: Opened) =>
  signedIn && signedIn.actor.id !== link.actor.id ? signedIn.actor.displayName : undefined;

export function bindEmail(app: Hono<Env>, deps: EmailDeps): void {
  const secureCookies = secure(deps.publicUrl);
  const { service } = deps;
  const email = new Hono();

  email.use("*", deps.sameSite);
  // Errors thrown here, including the origin check's refusal, are pages too.
  email.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 403) {
      return notice(c, 403, "Nothing was recorded", "This form was sent from another site.");
    }
    // As the API's own handler: logged as its kind deserves, and a busy database is worth the
    // same post again shortly (RFC 9110, 10.2.3). A refusal keeps its status and the service's
    // sentence; nothing else's words reach the page (D-7).
    const failure = apiErrorOf(error);
    logFailure(String(c.get("requestId")), error);
    if (failure.status === 503) return busy(c);
    if (failure.status < 500 && isPageStatus(failure.status))
      return notice(
        c,
        failure.status,
        "Nothing was recorded",
        isServiceError(error) ? error.message : "The request could not be completed.",
      );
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
  // A decision's reason is as long as a comment, so its form takes the comment's room (D-3), and
  // the id of each item it cites, up to the most a Case holds (runtime R5-1).
  const decisionLimit = limit(EMAIL_DECISION_LIMIT, "The form is too large", "recorded");
  const commentLimit = limit(EMAIL_COMMENT_LIMIT, "The comment is too large", "posted");
  /** A file too large for the request, said on the page itself, which the link still opens. */
  const tooLargeFile = (c: Context, o: Opened) =>
    again(c, 413, o, { uploadRefusal: fileTooLarge(EMAIL_UPLOAD_MAX_BYTES).message });
  /**
   * A body that may carry a file: one that says it is past `EMAIL_UPLOAD_LIMIT` is refused before a
   * byte is read; any other is read as it arrives and stopped there (`readUpload`), whether or not
   * it says its length.
   */
  const uploadLimit: MiddlewareHandler = async (c, next) => {
    if (Number(c.req.header("content-length") ?? 0) <= EMAIL_UPLOAD_LIMIT) return next();
    const o = await opened(c);
    return "page" in o ? o.page : tooLargeFile(c, o);
  };

  /**
   * A decision's body: as large as a file only when it carries one, a page that takes a file
   * posting multipart; a decision alone carries its reason and every item it cites.
   */
  const decideLimit: MiddlewareHandler = (c, next) =>
    multipart(c) ? uploadLimit(c, next) : decisionLimit(c, next);

  /**
   * A post that carries files, read and stored while it holds one of a few slots, so the storage
   * writes and read backs at once stay bounded; past them, a page to try again shortly. Taken once
   * the link has opened, so a refused link takes none (quality api D-9).
   */
  const uploading = async (c: Context, read: () => Promise<Response>, done?: string) => {
    const answered = await emailedUploads(read);
    return answered === "busy" ? busy(c, done) : answered;
  };

  /**
   * A multipart post through an opened link, read as it arrives (`readUpload`): each file the route
   * takes stored under the link's checks, before the other fields are read; then `answer` with the
   * fields and files. Every file stored is deleted unless `answer` hands it to the service, which
   * then owns it (`handed`); a post that could not be read is answered as its refusal. A file the
   * service would not store, the link refused under its lock by another post's press among them,
   * is answered by the route as the service's own refusal (`refused`), as it would have been from
   * the operation the file went on to (D-1).
   */
  async function withUpload(
    c: Context,
    o: Opened,
    route: {
      takes: (field: string) => boolean;
      keepsTooLarge: boolean;
      textLimit: number;
      done: string;
      refused: (fields: DecisionFields, error: ServiceError) => Promise<Response> | Response;
    },
    answer: (fields: DecisionFields, handed: () => void) => Promise<Response>,
  ): Promise<Response> {
    const read = await readUpload(
      { contentType: c.req.header("content-type") ?? "" },
      c.req.raw.body,
      {
        ...route,
        stage: (part) =>
          service.emailStageFile(
            o.link,
            {
              ...(o.signedIn ? { signedInAs: o.signedIn.actor.id } : {}),
              ...(o.proof ? { accessCode: o.proof } : {}),
              contentType: part.contentType,
              originalName: part.filename,
            },
            part.body,
          ),
        discard: (files) => service.discardStaged(files),
      },
    );
    if ("failed" in read) {
      if (!isServiceError(read.failed)) throw read.failed;
      return route.refused(fieldsOf(read.fields), read.failed);
    }
    if ("refused" in read) return unread(c, o, read.refused, route.done);
    let handed = false;
    try {
      return await answer(fieldsOf(read.fields, read.files), () => {
        handed = true;
      });
    } finally {
      if (!handed) await service.discardStaged(read.files.map((f) => f.file));
    }
  }

  /** A multipart post not read: a file past its limit at the file, else a page for the form. */
  function unread(c: Context, o: Opened, why: UploadRefusal, done: string) {
    if (why === "file too large") return tooLargeFile(c, o);
    if (why === "form too large")
      return notice(
        c,
        413,
        "The form is too large",
        `Nothing was ${done}. Shorten what you typed and send it again from the page.`,
      );
    return notice(
      c,
      400,
      "The form could not be read",
      `Nothing was ${done}. Send it again from the page.`,
    );
  }

  /** An opened link with who is signed in here and, for a participant, the code's proof this browser holds. */
  const openedLink = async (c: Context, secret: string, link: ResolvedLink) => {
    const proof =
      link.actor.kind === "external_participant"
        ? await codeProof(c, deps.kms, { secret, linkId: link.id, secure: secureCookies })
        : undefined;
    return { link, signedIn: await callerFrom(c, deps), ...(proof ? { proof } : {}) };
  };

  /**
   * A Member's ask that closed, for that Member signed in here: the case's address, which opens it
   * as GitHub opens a notification's thread; anyone else is told it closed (wave 7, D-17).
   */
  const ownClosedAsk = async (
    c: Context,
    rejected: { actorId?: string | undefined; closed?: ClosedAsk | undefined },
  ) => {
    if (!rejected.closed || !viewing(c)) return undefined;
    const caller = await callerFrom(c, deps);
    return caller?.actor.id === rejected.actorId ? rejected.closed.path : undefined;
  };

  /**
   * The link the path names, or the page saying why it does not open, with the rejection audited.
   * A used link is gone (410) to a page request, and to a post it lost to an earlier one (409).
   */
  const opened = async (c: Context): Promise<Opened | { page: Response }> => {
    const secret = c.req.param("link") ?? "";
    const resolved = await service.resolveMagicLink(secret);
    if (resolved.ok) return { secret, ...(await openedLink(c, secret, resolved.link)) };
    if (resolved.organizationId) {
      await service.recordLinkRejection({
        ...resolved,
        organizationId: resolved.organizationId,
        on: viewing(c) ? "view" : "post",
      });
    }
    const own = await ownClosedAsk(c, resolved);
    if (own) return { page: c.redirect(own, 303) };
    const { closed } = resolved;
    const used = resolved.reason === "used" ? (viewing(c) ? 410 : 409) : undefined;
    const shown = await service.emailRejectedLink(resolved);
    return { page: await rejectionPage(c, secret, resolved.reason, used, shown, closed) };
  };

  /**
   * The emailed page again, with what the post left to show (docs/product-principles.md, 5: one
   * screen); an External Participant's is their own, which names no one signed in here (2).
   */
  const again = async (c: Context, status: PageStatus, o: Opened, typed: Typed) =>
    participating(o)
      ? participantAgain(c, status, o, typed)
      : landingPage(
          c,
          status,
          o.secret,
          await service.emailLanding(o.link, o.secret, o.signedIn?.actor.id),
          typed,
          signedInName(o),
        );

  /**
   * A participant's page, which the service builds only with the access code's proof where their
   * Requirement asks for one; without it, the code's page, whatever path asked (a body over the
   * limit included), so no answer shows what is asked before the code (wave 7).
   */
  async function participantAgain(c: Context, status: PageStatus, o: Opened, typed: Typed) {
    try {
      return participantPage(
        c,
        status,
        o.secret,
        await service.participantView(o.link, o.proof),
        typed,
      );
    } catch (error) {
      if (!isServiceError(error) || error.details.link_rejection !== "access_code_required")
        throw error;
      const gated = await codeGate(c, o, 403);
      if (gated) return gated;
      throw error;
    }
  }

  /**
   * The access code's page in place of a participant's, while their Requirement asks for a code this
   * browser has not entered (wave 7); undefined when it asks for none or the proof holds.
   */
  async function codeGate(c: Context, o: Opened, status: PageStatus, problem?: string) {
    if (!participating(o)) return undefined;
    const gate = await service.accessCodeGate(o.link, o.proof);
    if (gate.state === "open" || gate.state === "proven") return undefined;
    return accessCodePage(c, status, o.secret, gate, problem);
  }

  /**
   * The page for a post the link itself refused: another post used it first, it needs the
   * recipient's own sign-in on this browser, or it no longer opens. Nothing for any other failure.
   * `nothing` says what was not done.
   */
  async function linkFailurePage(c: Context, o: Opened, error: ServiceError, nothing: string) {
    const rejection = error.details.link_rejection as LinkRejection | undefined;
    if (rejection === "used") return notice(c, 409, linkRejectionMessages.used, nothing);
    const gated = rejection === "access_code_required" ? await codeGate(c, o, 403) : undefined;
    if (gated) return gated;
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
    // What the post before this page left, once: a file added, a comment posted, or why a
    // decision was not recorded; never from the address, so a reload shows it no more (D-2).
    const flash = await takeFlash(c, deps.kms, {
      secret: o.secret,
      linkId: o.link.id,
      secure: secureCookies,
    });
    const typed: Typed = flash?.typed ?? {};
    // Showing the page records only that the link was first opened, and, below, a refused view as
    // `on: "view"`: a mail scanner fetches it too, so nothing a person does is recorded from it
    // (docs/security.md, D-6).
    if (participating(o)) return (await codeGate(c, o, 200)) ?? again(c, 200, o, typed);
    const { secret, link, signedIn } = o;
    const view = await service.emailLanding(link, secret, signedIn?.actor.id);
    if (view.signIn.required && !view.signIn.satisfied) {
      await service.recordLinkRejection({
        organizationId: link.organization.id,
        reason: signedIn ? "wrong_actor" : "sign_in_required",
        on: "view",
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
   * A post that adds or decides: the link interacted with, and for a participant whose Requirement
   * asks for an access code this browser has not entered, the code's page in its place (wave 7).
   */
  const acting = async (c: Context): Promise<Opened | { page: Response }> => {
    const o = await interacted(c);
    if ("page" in o) return o;
    const gated = await codeGate(c, o, 403);
    return gated ? { page: gated } : o;
  };

  /** The file a form posted, added as the link's recipient, once for the page's key. */
  const addFile = (o: Opened, file: StagedFile, fields: DecisionFields) =>
    service.emailAddEvidence(o.link, {
      ...(o.signedIn ? { signedInAs: o.signedIn.actor.id } : {}),
      ...(o.proof ? { accessCode: o.proof } : {}),
      file,
      documentTypeSlug: fields.documentTypeSlug,
      ...(fields.name ? { name: fields.name } : {}),
      uploadKey: fields.uploadKey,
    });

  /** What a post keeps for the page it redirects to, for this link alone. */
  const keep = (c: Context, o: Opened, flash: Flash) =>
    keepFlash(c, deps.kms, { secret: o.secret, linkId: o.link.id, secure: secureCookies }, flash);

  /**
   * The page again after a post that changed something, by a redirect, so a reload or the back
   * button sends nothing again; when what it carries does not fit, the page itself, which the
   * page's one-time key keeps from adding a file twice.
   */
  async function afterChange(c: Context, o: Opened, status: PageStatus, typed: Typed, at: string) {
    if (await keep(c, o, { typed })) return c.redirect(`/email/${o.secret}${at}`, 303);
    return again(c, status, o, typed);
  }

  /**
   * The files a decision form posts and the decision, by the one service operation that binds files
   * then decides (quality api D-5): all of them or nothing, the decision citing what the page showed
   * less what a file replaced, plus each file; the files only with an Outcome that satisfies (D-4).
   */
  const submitPosted = (o: Opened, fields: DecisionFields, overrides: unknown[]) => {
    const { rationale, condition_text, check_overrides, asks, outcome } = decideBody(
      o.link,
      fields,
      overrides,
    );
    return service.emailSubmit(o.link, {
      ...(o.signedIn ? { signedInAs: o.signedIn.actor.id } : {}),
      ...(o.proof ? { accessCode: o.proof } : {}),
      ...(o.signedIn?.signIn ? { signIn: o.signedIn.signIn } : {}),
      files: fields.files,
      decide: {
        outcome,
        ...(rationale ? { rationale } : {}),
        ...(condition_text ? { condition_text } : {}),
        ...(check_overrides ? { check_overrides: check_overrides as never } : {}),
        ...(asks ? { asks: asks as never } : {}),
      },
      shown: fields.evidenceIds,
    });
  };

  /**
   * What a participant's page after says, from their page as it stands once the decision is
   * recorded: each file they sent named by the version sent (outside O13).
   */
  async function participantDone(o: Opened) {
    const view = await service.participantView(o.link, o.proof);
    return {
      organization: { name: view.organization.name },
      recipient: { name: view.recipient.name },
      done: view.done,
      caseLine: view.caseLine,
      evidence: view.evidence.map((e) => ({ label: e.sent ?? e.label })),
      next: view.next,
    };
  }

  /**
   * Why a decision from the page was not recorded: the page again with why where the form shows
   * it, or the page for the failure. Nothing was recorded, a file chosen with it included, since a
   * submit binds its files and decides in one transaction.
   */
  function notDecided(
    c: Context,
    o: Opened,
    error: unknown,
    at: {
      fields: DecisionFields;
      overrides: ReturnType<typeof reasonsSent>;
    },
  ) {
    const typed = (message: string, refused: ServiceError): Typed => ({
      ...refusedDecision(at.fields, at.overrides, message, refused),
      // A refusal of a file chosen is said at the file: its size, or a type the page does not take.
      ...(at.fields.files.length && fileRefusal(refused) ? { uploadRefusal: message } : {}),
    });
    return formRefused(c, o, "Nothing was recorded", error, typed);
  }

  /**
   * A decision from the page. A file chosen goes with an Outcome that satisfies the Requirement
   * alone; with Return, Reject, or Decline it is deleted as soon as the Outcome is read, never
   * checked or recorded, and the page after says so. The Outcome is the pressed button, which a
   * browser sends after the files, so a file is stored as it arrives and judged once the post is
   * read. Recorded, the browser is sent to the page after (`/decided`); refused after its file
   * was added, to the page again with both said; refused with nothing changed, the page again.
   */
  email.post("/:link/decide", decideLimit, async (c) => {
    const o = await acting(c);
    if ("page" in o) return o.page;
    if (!multipart(c)) return decide(c, o, await formFields(c), () => {});
    return uploading(c, () =>
      withUpload(
        c,
        o,
        // A file too large goes on: only an Outcome that takes it refuses it (D-4).
        {
          takes: (f) => f === "file" || FILE_ROW.test(f),
          keepsTooLarge: true,
          textLimit: EMAIL_DECISION_LIMIT,
          done: "recorded",
          refused: (fields, error) => decideRefused(c, o, fields, error),
        },
        (fields, handed) => decide(c, o, fields, handed),
      ),
    );
  });

  /**
   * A decision that would complete the Requirement while the checks found concerns the person has
   * not confirmed they saw: nothing is recorded, and the page comes back with the concerns and one
   * press to decide anyway (clarity critique, decider: DocuSign takes you through each required
   * field before Finish). A submission, a participant's page, and an Outcome that does not
   * complete it (Return, Reject) are never held, nor a press the decision refuses anyway
   * (`refusedAnyway`). The confirmation names the concerns it was shown, by their fingerprint, so
   * one found since asks again.
   */
  async function concernsUnseen(c: Context, o: Opened, fields: DecisionFields) {
    if (participating(o)) return undefined;
    const view = await service.emailLanding(o.link, o.secret, o.signedIn?.actor.id);
    const outcome = view.outcomes.find((x) => x.name === fields.outcome);
    const concerns = view.requirement.concerns ?? [];
    const asked =
      outcome &&
      isSatisfying(outcome.effect) &&
      view.requirement.kind !== "submission" &&
      concerns.length > 0 &&
      fields.concernsSeen !== concernsSeen(concerns);
    if (!asked || refusedAnyway(view, outcome, fields)) return undefined;
    return landingPage(
      c,
      409,
      o.secret,
      view,
      { ...typedOf(fields), confirm: { outcome: outcome.name, seen: concernsSeen(concerns) } },
      signedInName(o),
    );
  }

  /**
   * Whether a press is one the decision refuses, or records past what the concerns were found on,
   * so the confirmation, the last thing asked before a decision records, is not asked first: the
   * sign-in the Requirement needs, missing; the evidence shown, no longer the case's; the condition's
   * text or a missing file, not given; or a file sent with it, new evidence no check has read.
   */
  const refusedAnyway = (
    view: LandingView,
    outcome: LandingView["outcomes"][number],
    fields: DecisionFields,
  ) =>
    (view.signIn.required && !view.signIn.satisfied) ||
    fields.evidenceIds.join(" ") !== view.evidence.map((e) => e.id).join(" ") ||
    (outcome.effect === "satisfies_with_condition" && !fields.conditionText.trim()) ||
    view.requirement.blocked !== undefined ||
    fields.files.length > 0;

  async function decide(
    c: Context,
    o: Opened,
    posted: DecisionFields,
    handed: () => void,
  ): Promise<Response> {
    const { link, signedIn } = o;
    if (!posted.outcome) {
      return notice(
        c,
        400,
        "Choose an outcome",
        "Nothing was recorded. Go back and press one of the buttons.",
      );
    }
    const fields = posted;
    const unseen = await concernsUnseen(c, o, fields);
    if (unseen) return unseen;
    const overrides = reasonsSent(fields);
    // Files chosen go with the decision only when its Outcome satisfies, which the service decides.
    let fileNotAdded = false;
    try {
      if (fields.files.length) {
        handed();
        fileNotAdded = !(await submitPosted(o, fields, overrides)).filesAdded;
      } else
        await service.execute(
          "decide",
          emailCaller(link, signedIn, o.proof),
          decideBody(link, fields, overrides),
        );
    } catch (error) {
      return decideRefused(c, o, fields, error);
    }
    return decided(c, o, fileNotAdded);
  }

  /**
   * A decision the service refused. Lost to another post through this link, the same person's own
   * press, whose decision is recorded: a browser shows this answer, not the winner's, so this one
   * keeps the page after too, which reads the decision recorded; no file of its own is said not
   * added (D-1). Anything else is the page again with why.
   */
  function decideRefused(c: Context, o: Opened, fields: DecisionFields, error: unknown) {
    if (!isServiceError(error) || error.details.link_rejection !== "used")
      return notDecided(c, o, error, { fields, overrides: reasonsSent(fields) });
    return decided(c, o, false);
  }

  /** The browser sent to the page after a recorded decision, what it shows kept for it. */
  async function decided(c: Context, o: Opened, fileNotAdded: boolean) {
    // What the participant's page after shows, from the page as the decision left it.
    const done: ParticipantDone | undefined = participating(o)
      ? await participantDone(o).catch(() => undefined)
      : undefined;
    // The decision is recorded: a page after that cannot be kept must not say it was not. The
    // link's own page then says it was used and what was decided.
    await keep(c, o, { decided: { fileNotAdded, ...(done ? { participant: done } : {}) } }).catch(
      (error: unknown) => logFailure(String(c.get("requestId")), error),
    );
    return c.redirect(`/email/${o.secret}/decided`, 303);
  }

  /**
   * The page after a recorded decision, which the decision's post redirects to, so a reload sends
   * nothing again: shown once, from what the post kept, to the browser that decided; any other
   * request for it is sent to the link's own page, which says it was used and what was decided.
   */
  email.get("/:link/decided", async (c) => {
    const secret = c.req.param("link");
    const resolved = await service.resolveMagicLink(secret);
    const linkId = resolved.ok ? resolved.link.id : resolved.linkId;
    const flash = linkId
      ? await takeFlash(c, deps.kms, { secret, linkId, secure: secureCookies })
      : undefined;
    const decided = flash?.decided;
    if (resolved.ok || !decided || resolved.reason !== "used")
      return c.redirect(`/email/${secret}`, 303);
    const { fileNotAdded } = decided;
    if (decided.participant)
      return participantDonePage(c, { ...decided.participant, fileNotAdded });
    return memberDecided(c, resolved, fileNotAdded);
  });

  /** A Member's page after their decision, read as the used link's; one not readable says so. */
  async function memberDecided(
    c: Context,
    resolved: Extract<Awaited<ReturnType<Service["resolveMagicLink"]>>, { ok: false }>,
    fileNotAdded: boolean,
  ) {
    try {
      const { organizationId, actorId, linkId } = resolved;
      const shown =
        organizationId && actorId && linkId
          ? await service.emailUsedLink({ organizationId, actorId, linkId })
          : undefined;
      const organization = shown && (await service.emailRejectedLink(resolved))?.organization;
      if (!shown?.decided || "caseLine" in shown || !organization)
        throw new Error("The recorded decision is not readable.");
      return decidedPage(c, { ...shown, decided: shown.decided, organization, fileNotAdded });
    } catch (error) {
      logFailure(String(c.get("requestId")), error);
      return notice(c, 200, "Your decision was recorded", "This page could not be shown.");
    }
  }

  /**
   * An access code typed on a participant's page (wave 7; docs/api-surface.md, Emailed pages): right,
   * the browser keeps its proof and goes to the page; wrong, the page again with how many tries are
   * left, the field empty; the fifth wrong try locks it and the page says the Organization was told.
   */
  email.post("/:link/access-code", formLimit, async (c) => {
    const o = await interacted(c);
    if ("page" in o) return o.page;
    const form = await formOf(c);
    const code = typeof form.code === "string" ? form.code : "";
    const gate = await service.tryAccessCode(o.link, code);
    if (gate.state === "open") return c.redirect(`/email/${o.secret}`, 303);
    if (gate.state === "proven") {
      await keepCodeProof(
        c,
        deps.kms,
        { secret: o.secret, linkId: o.link.id, secure: secureCookies },
        gate.proof,
      );
      return c.redirect(`/email/${o.secret}`, 303);
    }
    if (gate.state === "ask")
      return gate.wait
        ? accessCodePage(c, 429, o.secret, gate, accessCode.wait)
        : accessCodePage(c, 422, o.secret, gate, accessCode.wrong(gate.left));
    return accessCodePage(c, gate.state === "locked" ? 403 : 200, o.secret, gate);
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
   * browser to the page, with the file listed and the decision form still there, and what was typed
   * in the decision's fields beside it kept. The page's key makes a repeated post answer the file
   * already added.
   */
  email.post("/:link/evidence", uploadLimit, async (c) => {
    const o = await acting(c);
    if ("page" in o) return o.page;
    return uploading(
      c,
      () =>
        withUpload(
          c,
          o,
          {
            takes: (f) => f === "file",
            keepsTooLarge: false,
            textLimit: EMAIL_COMMENT_LIMIT,
            done: "added",
            refused: (fields, error) => addRefused(c, o, fields, error),
          },
          (fields, handed) => addPosted(c, o, fields, handed),
        ),
      "added",
    );
  });

  async function addPosted(
    c: Context,
    o: Opened,
    fields: DecisionFields,
    handed: () => void,
  ): Promise<Response> {
    const kept = typedOf(fields);
    const { file } = fields;
    if (!file || !isStaged(file))
      return again(c, 400, o, { uploadRefusal: "Choose a file to add.", ...kept });
    try {
      handed();
      await addFile(o, file, fields);
    } catch (error) {
      return addRefused(c, o, fields, error);
    }
    // The page after carries what was typed one way, the flash, or the page itself (quality D-2).
    return afterChange(c, o, 200, { done: "file", ...kept }, "#upload");
  }

  /** A file the service would not add: the page again with why at the file, what was typed kept. */
  function addRefused(c: Context, o: Opened, fields: DecisionFields, error: unknown) {
    const kept = typedOf(fields);
    return formRefused(c, o, "Nothing was added", error, (problem) => ({
      uploadRefusal: problem,
      ...kept,
    }));
  }

  /**
   * A text the page posts under the link's comment rule, from the form's `field`, its line breaks
   * one newline each (a form sends CRLF, which the field's `maxlength` counts as one), sent on to the
   * page with what it did in the flash (`afterChange`, D-2), so a reload posts nothing twice;
   * refused, the page again with the text kept and why at its field. The link stays unused.
   */
  const textPost =
    (
      field: "body" | "reason",
      send: (o: Opened, text: string) => Promise<unknown>,
      at: { done: "comment" | "cant"; nothing: string },
    ) =>
    async (c: Context) => {
      const o = await interacted(c);
      if ("page" in o) return o.page;
      const form = await formOf(c);
      const value = form[field];
      const text = lines(typeof value === "string" ? value : "");
      try {
        await send(o, text);
      } catch (error) {
        return formRefused(c, o, at.nothing, error, (problem) =>
          at.done === "comment" ? { comment: { text, problem } } : { cant: { text, problem } },
        );
      }
      return afterChange(c, o, 200, { done: at.done }, `#${at.done}`);
    };
  const signedInOf = ({ signedIn }: Opened) => (signedIn ? { signedInAs: signedIn.actor.id } : {});

  /** Posts a comment on the case (docs/api-surface.md, Emailed pages). */
  email.post(
    "/:link/comment",
    commentLimit,
    textPost("body", (o, body) => service.emailComment(o.link, { ...signedInOf(o), body }), {
      done: "comment",
      nothing: "Nothing was posted",
    }),
  );

  /**
   * "I can't do this" (docs/api-surface.md, Emailed pages): a comment telling whoever manages the
   * case why, the person staying asked, and the page again with who was told.
   */
  email.post(
    "/:link/cant",
    commentLimit,
    textPost("reason", (o, reason) => service.emailCantDo(o.link, { ...signedInOf(o), reason }), {
      done: "cant",
      nothing: "Nothing was sent",
    }),
  );

  /**
   * Step aside (wave 7, outside O25): while others the Requirement asks may decide it, the person
   * steps out so it waits on them alone, and they are told at once; a reason given goes on the case
   * as their comment in the same transaction (review S1). Server-confirmed: the page that answers
   * says who is asked now. The link is checked, not used, and stops by itself once the person's
   * Assignment closes.
   */
  email.post("/:link/aside", commentLimit, async (c) => {
    const o = await interacted(c);
    if ("page" in o) return o.page;
    const form = await formOf(c);
    const text = lines(typeof form.reason === "string" ? form.reason : "").trim();
    let asked: string[];
    try {
      ({ asked } = await service.emailStepAside(o.link, { ...signedInOf(o), reason: text }));
    } catch (error) {
      return formRefused(c, o, "Nothing was changed", error, (problem) => ({
        cant: { text, problem },
      }));
    }
    // Who is asked now, read after the command, not from the page before it (review N7).
    return notice(c, 200, "You stepped aside", stepAside.done(asked));
  });

  email.get("/:link/evidence/:evidence", async (c) => {
    const o = await opened(c);
    if ("page" in o) return o.page;
    const gated = await codeGate(c, o, 403);
    if (gated) return gated;
    const url = await service.emailEvidenceUrl(o.link, c.req.param("evidence"));
    if (!url) return notice(c, 404, "That file was not found", "It may have been replaced.");
    return c.redirect(url, 302);
  });

  /**
   * One-click unsubscribe (wave 7, ET-7; RFC 8058): the mail client's `POST` turns off what the
   * sealed token names, from any origin, since the mail provider sends it, and nothing else; the
   * `GET` a person or a mail scanner opens answers a page with one button and changes nothing.
   */
  // At most 20 a minute for one token and 600 a minute in all, so a flood of tokens, made up or
  // a scanner's, never runs the key service without end (review N4).
  const unsubscribing = windowLimiter(20, 60_000);
  const tooMany = (sealed: string) => {
    const now = new Date();
    // A limiter's key is short: the token's digest stands for it.
    const token = createHash("sha256").update(sealed).digest("hex");
    if (unsubscribing.slowed(token, now) || unsubscribing.slowed("all", now)) return true;
    unsubscribing.count(token, now);
    unsubscribing.count("all", now);
    return false;
  };
  const slowedPage = (c: Context) =>
    notice(c, 429, "Too many requests", "Wait a minute, then try again.");
  app.get("/email/unsubscribe/:token", async (c) => {
    const token = c.req.param("token");
    if (tooMany(token)) return slowedPage(c);
    if (!(await service.unsubscribeValid(token)))
      return notice(c, 404, "This link is not valid", "Check that you opened the whole link.");
    return page(
      c,
      200,
      noticeFooter.stop,
      html`${heading(noticeFooter.stop)}
<p class="text-pretty">You can turn them back on any time in your notification settings.</p>
<form method="post" action="/email/unsubscribe/${token}" class="flex flex-col"><button type="submit" class="${ui.button}">${noticeFooter.stop}</button></form>`,
    );
  });
  app.post("/email/unsubscribe/:token", formLimit, async (c) => {
    if (tooMany(c.req.param("token"))) return slowedPage(c);
    if (!(await service.unsubscribe(c.req.param("token"))))
      return notice(c, 404, "This link is not valid", "Check that you opened the whole link.");
    return notice(c, 200, "Done", noticeFooter.stopped);
  });

  app.route("/email", email);
}
