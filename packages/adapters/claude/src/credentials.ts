import { boundedFetch, PortError } from "@ofrecord/ports";

/** Workload identity federation's settings, the `ANTHROPIC_` ones (docs/deployment-profiles.md). */
interface Federation {
  ruleId: string;
  organizationId: string;
  serviceAccountId: string;
  workspaceId: string;
  /** The audience the metadata server's identity token is minted for. */
  audience: string;
}

/**
 * The secret `anthropic-key`, with the workspace a key scoped to a person must name, or the
 * settings to exchange an identity token for an access token.
 */
export type Credentials = { key: string; workspaceId?: string } | { federation: Federation };

/** The call's abort signal and the time limit its messages name. */
export const limit = (timeoutMs: number) => ({ timeoutMs, signal: AbortSignal.timeout(timeoutMs) });
type Deadline = ReturnType<typeof limit>;

/**
 * The header that authenticates one call: the key, or the held token. Without a deadline, a token
 * exchange takes its own 10 seconds, as at startup.
 */
type Authenticate = (deadline?: Deadline) => Promise<Record<string, string>>;

type Token = { token: string; expiresAt: number };

/** How long a token exchange may take when no call waits on it. */
const EXCHANGE_TIMEOUT_MS = 10_000;
/** A token with fewer than this many milliseconds left is renewed beside the call. */
const RENEW_WITHIN_MS = 120_000;
/** A held token serves until this many milliseconds before it expires. */
const SERVES_UNTIL_MS = 30_000;

/**
 * A fresh identity token from the metadata server (one with a `jti` is accepted once), exchanged at
 * `POST /v1/oauth/token` for an access token and its expiry. No message carries either token.
 */
async function exchange(f: Federation, base: string, metadataUrl: string, deadline: Deadline) {
  const query = new URLSearchParams({ audience: f.audience, format: "full" });
  const identity = `${metadataUrl}/computeMetadata/v1/instance/service-accounts/default/identity?${query}`;
  const init = { headers: { "Metadata-Flavor": "Google" } };
  const assertion = await boundedFetch(identity, init, { who: "metadata server", ...deadline });
  const body = JSON.stringify({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: assertion.trim(),
    federation_rule_id: f.ruleId,
    organization_id: f.organizationId,
    service_account_id: f.serviceAccountId,
    workspace_id: f.workspaceId,
  });
  const post = { method: "POST", headers: { "content-type": "application/json" }, body };
  const who = "Claude token exchange";
  const text = await boundedFetch(`${base}/v1/oauth/token`, post, { who, ...deadline });
  try {
    const { access_token, expires_in } = JSON.parse(text);
    if (typeof access_token === "string" && access_token && Number(expires_in) > 0)
      return { token: access_token, expiresAt: Date.now() + Number(expires_in) * 1000 };
  } catch {}
  throw new PortError("provider_error", `The ${who} answered a body that is not a token.`);
}

/**
 * How the adapter authenticates: the key as `x-api-key`, or an access token, held in memory alone,
 * as a bearer. A call carries one or the other, never both. One renewal runs at a time, shared by
 * every call that needs it; a call waits for it, within its own time limit, only once the held
 * token no longer serves, so a renewal that fails never fails a call the held token can make.
 */
export function authenticator(
  credentials: Credentials,
  { base, metadataUrl }: { base: string; metadataUrl: string },
): Authenticate {
  if ("key" in credentials) {
    const { key, workspaceId } = credentials;
    const headers = {
      "x-api-key": key,
      ...(workspaceId && { "anthropic-workspace-id": workspaceId }),
    };
    return async () => headers;
  }
  let held: Token | undefined;
  let renewal: Promise<Token> | undefined;
  return async (deadline = limit(EXCHANGE_TIMEOUT_MS)) => {
    const left = (held?.expiresAt ?? 0) - Date.now();
    const serves = left >= SERVES_UNTIL_MS;
    if (left < RENEW_WITHIN_MS)
      renewal ??= exchange(
        credentials.federation,
        base,
        metadataUrl,
        serves ? limit(EXCHANGE_TIMEOUT_MS) : deadline,
      )
        .then((token) => (held = token))
        .finally(() => (renewal = undefined));
    if (serves) renewal?.catch(() => undefined);
    const { token } = (serves ? held : await renewal) as Token;
    return { authorization: `Bearer ${token}` };
  };
}
