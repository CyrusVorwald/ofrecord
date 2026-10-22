import {
  accessTokenOf,
  boundedFetch,
  codeOfStatus,
  isJsonObject,
  PortError,
  retryAfterMs,
} from "@ofrecord/ports";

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

/**
 * A refusal by its status (`codeOfStatus`), carrying the status and the wait `Retry-After` names,
 * as the vendor client's are; until the adapter takes Anthropic's SDK, which reads them itself.
 */
const byStatus =
  (who: string) =>
  ({ status, headers }: { status: number; headers: Headers }) => {
    const wait = retryAfterMs(headers.get("retry-after"));
    return new PortError(codeOfStatus(status), `The ${who} answered ${status}.`, {
      status,
      ...(wait === undefined ? {} : { retryAfterMs: wait }),
    });
  };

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
  const metadata = { who: "metadata server", refusal: byStatus("metadata server"), ...deadline };
  const assertion = await boundedFetch(identity, init, metadata);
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
  const exchanged = { who, refusal: byStatus(who), ...deadline };
  const text = await boundedFetch(`${base}/v1/oauth/token`, post, exchanged);
  let answered: unknown;
  try {
    answered = JSON.parse(text);
  } catch {}
  const { value, expiresAt } = accessTokenOf(
    isJsonObject(answered) ? answered : {},
    who,
    Date.now(),
  );
  return { token: value, expiresAt: expiresAt as number };
}

/**
 * How the adapter authenticates: the key as `x-api-key`, or an access token, held in memory alone,
 * as a bearer. A call carries one or the other, never both. One renewal runs at a time, shared by
 * every call that needs it; a call waits for it, within its own time limit, only once the held
 * token no longer serves, so a renewal that fails never fails a call the held token can make.
 */
function authenticator(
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

/**
 * The authenticator for `credentials`, tried once at startup: with federation the first token is
 * exchanged then, and when that fails the failure is logged as `what` and the answer is null, so
 * the process starts with that method absent and a restart brings it back.
 */
export async function startAuthenticated(
  options: {
    credentials: Credentials;
    url?: string;
    metadataUrl?: string;
    log?: (m: string) => void;
  },
  host: string,
  what: string,
): Promise<{ base: string; authenticate: Authenticate } | null> {
  const base = options.url ?? `https://${host}`;
  const metadataUrl = options.metadataUrl ?? "http://metadata.google.internal";
  const authenticate = authenticator(options.credentials, { base, metadataUrl });
  try {
    await authenticate();
  } catch (error) {
    (options.log ?? console.error)(
      `${what} unavailable until a restart. ${(error as Error).message}`,
    );
    return null;
  }
  return { base, authenticate };
}

/** One `POST` to the Messages API within `deadline`, authenticated, never retried; its body as text. */
export async function postMessage(
  { base, authenticate }: { base: string; authenticate: Authenticate },
  body: string,
  deadline: Deadline,
): Promise<string> {
  const headers = {
    ...(await authenticate(deadline)),
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
  };
  const init = { method: "POST", headers, body };
  const who = "Claude API";
  return boundedFetch(`${base}/v1/messages`, init, { who, refusal: byStatus(who), ...deadline });
}

/**
 * One streaming `POST` to the Messages API within `deadline`, its events handed to `each` as they
 * arrive; a refusal of the request, the deadline, and a dropped stream are port errors.
 */
export async function postStream(
  { base, authenticate }: { base: string; authenticate: Authenticate },
  body: string,
  deadline: Deadline,
  read: (body: ReadableStream<Uint8Array>) => Promise<void>,
): Promise<void> {
  const headers = {
    ...(await authenticate(deadline)),
    "anthropic-version": "2023-06-01",
    "content-type": "application/json",
    accept: "text/event-stream",
  };
  try {
    const response = await fetch(`${base}/v1/messages`, {
      method: "POST",
      headers,
      body,
      redirect: "error",
      signal: deadline.signal,
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw byStatus("Claude API")(response);
    }
    await read(response.body);
  } catch (error) {
    if (error instanceof PortError) throw error;
    // The time limit or the caller's stop, before the answer or while it streams: `timeout`.
    if (deadline.signal.aborted)
      throw new PortError(
        "timeout",
        `The Claude API did not finish within ${deadline.timeoutMs} ms.`,
      );
    throw new PortError("provider_error", "The Claude API stream broke off.");
  }
}
