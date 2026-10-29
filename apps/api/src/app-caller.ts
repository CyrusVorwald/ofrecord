import type { ResolvedAppToken, Service } from "@ofrecord/service";
import type { Context } from "hono";
import { type Caller, callerFrom, errorResponse } from "./caller.ts";

declare module "hono" {
  interface ContextVariableMap {
    /** The Installation's token the request carries, resolved once for the whole request. */
    appToken: Promise<ResolvedAppToken | null>;
  }
}

/*
 * An App's call under `/api` (ADR 0014, section 1; docs/security.md, App credentials): the bearer
 * token its Installation's client credentials got at `/oauth/token`, checked on every request, its
 * caller the App Actor on channel `app:<slug>`. Read once per request and kept on its context,
 * since the API version middleware reads the Installation's pin from it before the route runs.
 */

/** The bearer token a request carries, or null; a malformed header carries none. */
const bearerToken = (c: Context): string | null =>
  /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/i.exec(c.req.header("authorization") ?? "")?.[1] ?? null;

/** The Installation's token a request carries, resolved once; null with none or one that does not work. */
export function appTokenOf(
  c: Context,
  service: Pick<Service, "apps">,
): Promise<ResolvedAppToken | null> {
  const token = bearerToken(c);
  if (!token) return Promise.resolve(null);
  const known = c.get("appToken");
  if (known) return known;
  const pending = service.apps.resolve(token);
  c.set("appToken", pending);
  return pending;
}

/**
 * A bearer token that does not work: 401 with the challenge RFC 6750 (section 3.1) gives it, on
 * every `/api` route that takes one, so a client knows to get a new token rather than sign in.
 */
export function badTokenResponse(c: Context): Response {
  c.header("WWW-Authenticate", 'Bearer error="invalid_token"');
  return errorResponse(c, {
    status: 401,
    code: "not_signed_in",
    message: "This token no longer works. Ask for a new one.",
  });
}

/** What an `/api` request is made as: an App by its token, else the person its cookie names. */
export async function apiCallerFrom(
  c: Context,
  deps: { service: Service; publicUrl: string },
): Promise<Caller | "bad_token" | null> {
  const { service } = deps;
  if (bearerToken(c)) {
    const app = await appTokenOf(c, service);
    if (!app) return "bad_token";
    return {
      sessionId: "",
      member: null,
      session: app.session,
      actor: app.actor,
      channel: app.channel,
      app: app.app,
    };
  }
  return callerFrom(c, deps);
}
