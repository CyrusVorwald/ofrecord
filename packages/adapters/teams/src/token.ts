import {
  accessTokenOf,
  type Clock,
  type HeldToken,
  heldToken,
  isJsonObject,
  ProviderRefusal,
  vendorClient,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";

/** A token is renewed beside the call once fewer than five minutes are left. */
const RENEW_WITHIN_MS = 5 * 60 * 1000;
/** A held token no longer serves once fewer than this many milliseconds are left. */
const SERVES_UNTIL_MS = 60 * 1000;
const TIMEOUT_MS = 5000;
const WHO = "Microsoft sign-in service";

/**
 * Entra's answer that the app has no consent of its own in the tenant, by the `error` field its
 * error reference says to react to: `unauthorized_client` (AADSTS700016, the app is not added to
 * the tenant). Not `invalid_resource`: the resource asked for is Graph, whose principal is in every
 * tenant, so that answer means a wrong scope, a deployment fault consenting cannot clear.
 */
const UNCONSENTED = "unauthorized_client";

/** The `error` of an Entra refusal's body, or null for a body that names none. */
function entraError(body: string): string | null {
  try {
    const said: unknown = JSON.parse(body);
    const error = isJsonObject(said) ? said.error : undefined;
    return typeof error === "string" ? error : null;
  } catch {
    return null;
  }
}

/**
 * Entra's token endpoint, asked in a customer's tenant (`consent: true`): a 400 naming no consent
 * there is `not_consented`, which the app may say to that tenant's administrator, since consenting
 * is what clears it. Every other refusal is `provider_error`: a token the app cannot get for
 * another reason (a wrong scope, a bad secret, a tenant that does not exist) is the deployment's
 * fault, and consenting again cannot help.
 */
const inCustomerTenant = vendorClient({
  who: WHO,
  timeoutMs: TIMEOUT_MS,
  refusal: (answered) =>
    answered.status === 400 && entraError(answered.text()) === UNCONSENTED
      ? "not_consented"
      : "provider_error",
});

/**
 * Entra's token endpoint, asked in the deployment's own registration (the bot's, or a boundary's
 * tab): every refusal is `provider_error`, since an app missing there is the deployment
 * misregistered, never a customer's consent, and the chat port names no `not_consented`.
 */
const inOwnTenant = vendorClient({
  who: WHO,
  timeoutMs: TIMEOUT_MS,
  refusal: () => "provider_error",
});

/**
 * The app's own token from Entra by client credentials, for one scope (the Bot Connector's, or
 * Graph's), held until near its end (`heldToken`); `drop` forgets it, as after a 401. `consent`
 * when the tenant is a customer's, so its refusal of an app it never consented to is
 * `not_consented`.
 */
export function appToken(options: {
  cloud: TeamsCloud;
  tenantId: string;
  appId: string;
  appSecret: string;
  clock: Clock;
  scope: string;
  consent?: boolean;
}): HeldToken<string> {
  const { cloud, tenantId, clock } = options;
  const url = `${cloud.loginEndpoint}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;
  return heldToken(
    async () => {
      const client = options.consent ? inCustomerTenant : inOwnTenant;
      const answered = await client.ok(url, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: options.appId,
          client_secret: options.appSecret,
          scope: options.scope,
        }),
        headers: { "content-type": "application/x-www-form-urlencoded" },
      });
      return accessTokenOf(answered.json(), WHO, clock.now().getTime());
    },
    { advisoryMs: RENEW_WITHIN_MS, mandatoryMs: SERVES_UNTIL_MS, clock },
  );
}

/** The app's Graph token per tenant, each made once and held as `appToken` holds it. */
export function graphTokens(options: {
  cloud: TeamsCloud;
  appId: string;
  appSecret: string;
  clock: Clock;
}): (tenantId: string) => HeldToken<string> {
  const tokens = new Map<string, HeldToken<string>>();
  return (tenantId) => {
    let held = tokens.get(tenantId);
    if (!held) {
      held = appToken({
        ...options,
        tenantId,
        scope: `${options.cloud.graph}/.default`,
        consent: true,
      });
      tokens.set(tenantId, held);
    }
    return held;
  };
}

/**
 * One call with the app's token, made once more with a new token after a 401 the service itself
 * answered, since the held one may have been revoked. The token is had before the call, so a
 * refusal of the token endpoint is never read as the service's own 401. `again` tells the second
 * call it is one, so it never waits in place on top of it (`waitOnce`), and a 401 on a call that
 * already tried once more in place is not tried a third time: one try in place per call.
 */
export async function withToken<T>(
  token: HeldToken<string>,
  send: (bearer: string, again: boolean) => Promise<T>,
): Promise<T> {
  const bearer = await token.get();
  try {
    return await send(bearer, false);
  } catch (error) {
    if (!(error instanceof ProviderRefusal && error.status === 401) || error.triedAgain)
      throw error;
    token.drop();
    return send(await token.get(), true);
  }
}
