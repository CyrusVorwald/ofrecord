import type { Db } from "@ofrecord/db";
import type { Clock } from "@ofrecord/ports";
import {
  type CallerContext,
  isServiceError,
  type ResolvedSession,
  resolveSession,
} from "@ofrecord/service";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";

/**
 * Who is calling (docs/api-surface.md, REST conventions): the session cookie names a Member, and
 * every response carries the Actor, the Organization, and the channel. API tokens, OAuth for MCP,
 * and magic links are later packages and phases.
 */
export const SESSION_COOKIE = "ofrecord_session";
export const WEB_CHANNEL = "web";

export interface CallerDeps {
  db: Db;
  clock: Clock;
}

export interface Caller extends CallerContext {
  sessionId: string;
  member: ResolvedSession["member"];
}

/** The caller a request's cookie names, or null. */
export async function callerFrom(c: Context, deps: CallerDeps): Promise<Caller | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const resolved = await resolveSession(deps.db, token, deps.clock.now());
  if (!resolved) return null;
  return {
    sessionId: resolved.id,
    session: resolved.session,
    actor: resolved.actor,
    member: resolved.member,
    channel: WEB_CHANNEL,
  };
}

/** The API error shape: `{ error: { code, message, request_id } }` plus whatever the service adds beside it. */
export interface ApiError {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
  replayed?: boolean;
}

export const notSignedIn = (): ApiError => ({
  status: 401,
  code: "not_signed_in",
  message: "Sign in to continue.",
});

/** Every failure the API answers with, in one shape; unknown errors are hidden behind a generic message. */
export function apiErrorOf(error: unknown): ApiError {
  if (isServiceError(error)) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      details: error.details,
      ...(error.replayed ? { replayed: true } : {}),
    };
  }
  if (error instanceof HTTPException) {
    return {
      status: error.status,
      code: error.status === 403 ? "forbidden" : "request_failed",
      message:
        error.status === 403
          ? "The request came from another site, or sent no content type."
          : error.message || "The request could not be completed.",
    };
  }
  if (isApiError(error)) return error;
  return { status: 500, code: "internal", message: "The request could not be completed." };
}

export const isApiError = (e: unknown): e is ApiError =>
  typeof e === "object" &&
  e !== null &&
  "status" in e &&
  "code" in e &&
  "message" in e &&
  !(e instanceof Error);

/** The fields the service may add beside `error` (docs/api-surface.md); anything else stays inside the process. */
export const errorDetailKeys = ["issues", "refusal", "current", "report"] as const;

/** The response body and headers for an error. */
export function errorResponse(c: Context, error: ApiError): Response {
  const requestId = c.get("requestId") as string | undefined;
  if (error.replayed) c.header("Idempotent-Replayed", "true");
  const details = Object.fromEntries(
    errorDetailKeys
      .filter((k) => error.details?.[k] !== undefined)
      .map((k) => [k, error.details?.[k]]),
  );
  return c.json(
    {
      ...details,
      error: { code: error.code, message: error.message, request_id: requestId ?? null },
    },
    error.status as 400,
  );
}

/** What every success carries beside the operation's output (docs/api-surface.md, REST conventions). */
export function meta(c: Context, caller: CallerContext) {
  return {
    actor: {
      id: caller.actor.id,
      kind: caller.actor.kind,
      display_name: caller.actor.displayName,
    },
    organization_id: caller.session.organizationId,
    channel: caller.channel,
    request_id: (c.get("requestId") as string | undefined) ?? null,
  };
}
