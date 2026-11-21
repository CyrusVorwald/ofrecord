import {
  type ApiErrorBody,
  type ErrorCode,
  type ErrorDetailKey,
  errorDetails,
  type Meta,
} from "@ofrecord/schemas";
import {
  busyDatabase,
  type CallerContext,
  isServiceError,
  type ResolvedLink,
  type ResolvedSession,
  SESSION_TTL_SECONDS,
  type Service,
  type ServiceError,
} from "@ofrecord/service";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import type { CookiePrefixOptions } from "hono/utils/cookie";

/**
 * Who is calling (docs/api-surface.md, REST conventions): the session cookie names a Member, and
 * every response carries the Actor, the Organization, and the channel. On the `/email` pages only,
 * an emailed link stands for its one Actor and one Assignment instead (see `emailCaller`); it never
 * reaches `/api`.
 */
/** The session cookie's name, `__Host-ofrecord_session` on an HTTPS deployment (`cookieAt`). */
export const SESSION_COOKIE = "ofrecord_session";

/**
 * The Teams tab's session cookie (DECISIONS.md, the Teams tab): Teams' frame alone keeps it, as a
 * third-party cookie partitioned by Teams (CHIPS), `Secure` even in development, and `__Host-` on
 * HTTPS as the session cookie is (`cookieAt` before it). Setting and deleting both spread it,
 * since a browser deletes a partitioned cookie only by these same attributes, in its partition.
 */
export const TAB_SESSION_COOKIE = {
  httpOnly: true,
  sameSite: "None",
  secure: true,
  partitioned: true,
  path: "/",
  maxAge: SESSION_TTL_SECONDS,
} as const;

/** Whether the deployment's public address is HTTPS, so its cookies are `Secure` and prefixed. */
export const secure = (publicUrl: string) => new URL(publicUrl).protocol === "https:";

/**
 * A cookie's name prefix (RFC 6265bis, section 4.1.3), which Hono writes before the name, forcing
 * its attributes: `__Host-` for a cookie on path `/` (`Secure`, no `Domain`), which a sibling
 * subdomain cannot set; `__Secure-` for one on a narrower path, which no plain-HTTP answer can
 * set; none on a plain-HTTP development deployment, where a browser keeps neither.
 */
export const prefixOf = (secureCookies: boolean, path: string): CookiePrefixOptions | undefined =>
  secureCookies ? (path === "/" ? "host" : "secure") : undefined;

/** A cookie's path, `Secure` flag and prefix on a deployment whose cookies are `secureCookies`. */
export const cookieAt = (secureCookies: boolean, path: string) => {
  const prefix = prefixOf(secureCookies, path);
  return { path, secure: secureCookies, ...(prefix ? { prefix } : {}) };
};
export const WEB_CHANNEL = "web";
const EMAIL_CHANNEL = "email";

export interface CallerDeps {
  service: { sessions: Pick<Service["sessions"], "resolve"> };
  /** The deployment's public address, whose scheme names the session cookie. */
  publicUrl: string;
}

export interface Caller extends CallerContext {
  /** The browser session's id; empty for an App, which has none. */
  sessionId: string;
  /** The signed-in Member; null for an App (app-caller.ts). */
  member: ResolvedSession["member"] | null;
}

/** The caller a request's cookie names, or null. */
export async function callerFrom(c: Context, deps: CallerDeps): Promise<Caller | null> {
  const token = getCookie(c, SESSION_COOKIE, prefixOf(secure(deps.publicUrl), "/"));
  if (!token) return null;
  const resolved = await deps.service.sessions.resolve(token);
  if (!resolved) return null;
  return {
    sessionId: resolved.id,
    session: resolved.session,
    actor: resolved.actor,
    member: resolved.member,
    channel: WEB_CHANNEL,
    signIn: resolved.signIn,
  };
}

/**
 * The caller behind an emailed link: the link's own Actor on channel `email`, with the link used
 * inside the decision's transaction. A session cookie on the same browser only says who is signed
 * in, for a Requirement that needs sign-in; it never changes who decides.
 */
export function emailCaller(
  link: ResolvedLink,
  signedIn: Caller | null,
  /** The proof of the access code a participant entered on this browser (wave 7). */
  accessCode?: string,
): CallerContext {
  return {
    session: link.session,
    actor: link.actor,
    channel: EMAIL_CHANNEL,
    magicLink: {
      id: link.id,
      ...(signedIn ? { signedInAs: signedIn.actor.id } : {}),
      ...(accessCode ? { accessCode } : {}),
    },
    // The recipient's own sign-in on this browser, which a Decision resting on it records.
    ...(signedIn?.signIn ? { signIn: signedIn.signIn } : {}),
  };
}

/** The API error shape: `{ error: { code, message, request_id } }` plus whatever the service adds beside it. */
interface Failure {
  status: number;
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
  replayed?: boolean;
  /** How long to wait before the same request, in ms, when the service knows it; sent as `Retry-After`. */
  retryAfterMs?: number;
}

export const notSignedIn = (): Failure => ({
  status: 401,
  code: "not_signed_in",
  message: "Sign in to continue.",
});

/** Every failure the API answers with, in one shape; unknown errors are hidden behind a generic message. */
export function apiErrorOf(error: unknown): Failure {
  if (isServiceError(error)) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      details: error.details,
      ...(error.replayed ? { replayed: true } : {}),
      ...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
    };
  }
  if (error instanceof HTTPException) {
    const forbidden = error.status === 403;
    return {
      status: error.status,
      code: forbidden ? "forbidden" : "request_failed",
      message: forbidden
        ? "The request came from another site, or sent no content type."
        : "The request could not be completed.",
    };
  }
  if (error instanceof ApiFailure) return error.failure;
  // A database wait the pool's limits cut short, outside the registry's own translation.
  const busy = busyDatabase(error);
  if (busy)
    return {
      status: busy.status,
      code: busy.code,
      message: busy.message,
      ...(busy.retryAfterMs === undefined ? {} : { retryAfterMs: busy.retryAfterMs }),
    };
  return { status: 500, code: "internal", message: "The request could not be completed." };
}

/**
 * Writes a failure to the process log as its kind deserves (exploratory F15): a refusal or an
 * invalid request not at all, a limit per person (429) neither, a busy database or an away dependency
 * (503, worth the same request again) as one line, and a fault of OfRecord with its stack, so real errors stand out.
 */
export function logFailure(
  where: string,
  error: unknown,
  log: Pick<Console, "warn" | "error"> = console,
): void {
  const failure = apiErrorOf(error);
  if (failure.status < 500) return;
  if (failure.status === 503) log.warn(`${where} ${failure.code}: ${failure.message}`);
  else log.error(where, error);
}

/**
 * A refusal the service gave (a ServiceError below 500), for a route to answer with its own page
 * or address; anything else is rethrown, the server's own failure (quality api B-10).
 */
export function refusalOf(error: unknown): ServiceError {
  if (!isServiceError(error) || error.status >= 500) throw error;
  return error;
}

/** An API error thrown as an Error, which is what Hono hands to `app.onError`. */
export class ApiFailure extends Error {
  readonly failure: Failure;

  constructor(failure: Failure) {
    super(failure.message);
    this.name = "ApiFailure";
    this.failure = failure;
  }
}

/**
 * The fields the service may add beside `error` (docs/api-surface.md), as `@ofrecord/schemas`
 * defines the error body. Anything else stays inside the process.
 */
const errorDetailKeys = Object.keys(errorDetails) as ErrorDetailKey[];

/** A failure as every error response carries it: its code, its words, and its details. */
export function errorBodyOf(error: Failure, requestId: string | null): ApiErrorBody {
  const details = Object.fromEntries(
    errorDetailKeys
      .filter((k) => error.details?.[k] !== undefined)
      .map((k) => [k, error.details?.[k]]),
  ) as Omit<ApiErrorBody, "error">;
  return { ...details, error: { code: error.code, message: error.message, request_id: requestId } };
}

/**
 * A wait as `Retry-After` takes it (RFC 9110, 10.2.3): whole seconds, rounded up so a client that
 * waits exactly that long is not a moment early, and at least one.
 */
export const retryAfterSeconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

/**
 * A failure as its response: its status and body, and `Retry-After` when the service knows the wait
 * (a limit's window, a busy database, a provider's own wait). A wait it does not know is not guessed.
 */
export function errorResponse(c: Context, error: Failure): Response {
  if (error.replayed) c.header("Idempotent-Replayed", "true");
  if (error.retryAfterMs !== undefined)
    c.header("Retry-After", String(retryAfterSeconds(error.retryAfterMs)));
  return c.json(errorBodyOf(error, c.get("requestId") ?? null), error.status as 400);
}

/**
 * What every success carries beside the operation's output (docs/api-surface.md, REST
 * conventions), with the change-feed position the service answered as a decimal string (ADR 0011).
 */
export function meta(c: Context, caller: CallerContext, syncId: number): Meta {
  return {
    actor: {
      id: caller.actor.id,
      kind: caller.actor.kind,
      display_name: caller.actor.displayName,
    },
    organization_id: caller.session.organizationId,
    channel: caller.channel,
    request_id: c.get("requestId") ?? null,
    sync_id: String(syncId),
  };
}
