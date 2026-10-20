import { boundedFetch, type Clock, PortError } from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";

/** A token is used until five minutes before it ends. */
const TOKEN_MARGIN_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 5000;

/**
 * The app's own token from Entra by client credentials, for one scope (the Bot Connector's, or
 * Graph's), held until five minutes before it ends; `drop` forgets it, as after a 401.
 */
export function appToken(options: {
  cloud: TeamsCloud;
  tenantId: string;
  appId: string;
  appSecret: string;
  clock: Clock;
  scope: string;
}): { get(): Promise<string>; drop(): void } {
  let held: { value: string; until: number } | undefined;
  return {
    drop: () => {
      held = undefined;
    },
    async get() {
      const now = options.clock.now().getTime();
      if (held && now < held.until) return held.value;
      const body = new URLSearchParams({
        grant_type: "client_credentials",
        client_id: options.appId,
        client_secret: options.appSecret,
        scope: options.scope,
      });
      const answered = JSON.parse(
        await boundedFetch(
          `${options.cloud.loginEndpoint}/${encodeURIComponent(options.tenantId)}/oauth2/v2.0/token`,
          {
            method: "POST",
            body,
            headers: { "content-type": "application/x-www-form-urlencoded" },
          },
          { who: "Microsoft sign-in service", timeoutMs: TIMEOUT_MS },
        ),
      ) as { access_token?: unknown; expires_in?: unknown };
      if (typeof answered.access_token !== "string")
        throw new PortError("provider_error", "The Microsoft sign-in service answered no token.");
      const life = typeof answered.expires_in === "number" ? answered.expires_in * 1000 : 3_600_000;
      held = { value: answered.access_token, until: now + life - TOKEN_MARGIN_MS };
      return held.value;
    },
  };
}

/** The app's Graph token per tenant, each made once and held as `appToken` holds it. */
export function graphTokens(options: {
  cloud: TeamsCloud;
  appId: string;
  appSecret: string;
  clock: Clock;
}): (tenantId: string) => ReturnType<typeof appToken> {
  const tokens = new Map<string, ReturnType<typeof appToken>>();
  return (tenantId) => {
    let held = tokens.get(tenantId);
    if (!held) {
      held = appToken({ ...options, tenantId, scope: `${options.cloud.graph}/.default` });
      tokens.set(tenantId, held);
    }
    return held;
  };
}
