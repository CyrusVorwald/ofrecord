import type { ResolvedAppToken, Service } from "@ofrecord/service";
import type { Context } from "hono";
import { type Caller, callerFrom } from "./caller.ts";

/**
 * An App's call under `/api` (ADR 0014, section 1; docs/security.md, App credentials): the bearer
 * token its Installation's client credentials got at `/oauth/token`, checked on every request, its
 * caller the App Actor on channel `app:<slug>`. Read once per request, since the API version
 * middleware reads the Installation's pin from it before the route runs.
 */
const resolved = new WeakMap<Request, Promise<ResolvedAppToken | null>>();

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
  const known = resolved.get(c.req.raw);
  if (known) return known;
  const pending = service.apps.resolve(token);
  resolved.set(c.req.raw, pending);
  return pending;
}

/** What an `/api` request is made as: an App by its token, else the person its cookie names. */
export async function apiCallerFrom(
  c: Context,
  service: Service,
): Promise<Caller | "bad_token" | null> {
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
  return callerFrom(c, { service });
}
