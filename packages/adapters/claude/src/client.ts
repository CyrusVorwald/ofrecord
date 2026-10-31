import Anthropic, {
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from "@anthropic-ai/sdk";
import type { Message } from "@anthropic-ai/sdk/resources/messages";
import {
  accessTokenOf,
  cappedResponse,
  codeOfStatus,
  deadlineSignal,
  heldToken,
  ModelRefusal,
  PortError,
  statusRefusal,
  vendorClient,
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
type Credentials = { key: string; workspaceId?: string } | { federation: Federation };

/** What both claude adapters are built with. */
export interface ClaudeOptions {
  credentials: Credentials;
  /** Where to call; tests only. */
  url?: string;
  /** Google Cloud's metadata server; tests only. */
  metadataUrl?: string;
  /** Where the failure goes when the exchange at startup fails. */
  log?: (message: string) => void;
}

/** How long a token exchange may take when no call waits on it. */
const EXCHANGE_TIMEOUT_MS = 10_000;
/** A token with fewer than this many milliseconds left is renewed beside the call. */
const RENEW_WITHIN_MS = 120_000;
/** A held token serves until this many milliseconds before it expires. */
const SERVES_UNTIL_MS = 30_000;

const metadataServer = vendorClient({ who: "metadata server", timeoutMs: EXCHANGE_TIMEOUT_MS });
const EXCHANGE = "Claude token exchange";
const tokenExchange = vendorClient({ who: EXCHANGE, timeoutMs: EXCHANGE_TIMEOUT_MS });
const clock = { now: () => new Date() };

/**
 * A fresh identity token from the metadata server (one with a `jti` is accepted once), exchanged at
 * `POST /v1/oauth/token` for an access token and its expiry. No message carries either token.
 */
async function exchange(f: Federation, base: string, metadataUrl: string) {
  const query = new URLSearchParams({ audience: f.audience, format: "full" });
  const identity = await metadataServer.ok(
    `${metadataUrl}/computeMetadata/v1/instance/service-accounts/default/identity?${query}`,
    { headers: { "Metadata-Flavor": "Google" } },
  );
  const answered = await tokenExchange.ok(`${base}/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: identity.text().trim(),
      federation_rule_id: f.ruleId,
      organization_id: f.organizationId,
      service_account_id: f.serviceAccountId,
      workspace_id: f.workspaceId,
    }),
  });
  return accessTokenOf(answered.json(), EXCHANGE, Date.now());
}

/** One call's time limit and the signal it ends at: the limit, or the caller's stop. */
export interface Deadline {
  timeoutMs: number;
  signal: AbortSignal;
}

export const deadlineOf = (timeoutMs: number, stop?: AbortSignal): Deadline => ({
  timeoutMs,
  signal: deadlineSignal(timeoutMs, stop),
});

/** `work`, or `late()` as soon as `deadline` ends, whichever comes first. */
async function until<T>(deadline: Deadline, late: () => PortError, work: Promise<T>): Promise<T> {
  let stopped: () => void = () => undefined;
  const ended = new Promise<never>((_, reject) => {
    stopped = () => reject(late());
    if (deadline.signal.aborted) stopped();
    deadline.signal.addEventListener("abort", stopped, { once: true });
  });
  try {
    return await Promise.race([work, ended]);
  } finally {
    deadline.signal.removeEventListener("abort", stopped);
  }
}

/**
 * The SDK client a call within `deadline` makes its request on, and what a 401 it answers does:
 * forget the held token, so the next call exchanges a new one.
 */
export type ClaudeClient = (deadline: Deadline) => Promise<{ api: Anthropic; drop(): void }>;

/**
 * Anthropic's SDK client for `credentials`, made once at startup: never retrying (ADR 0006,
 * section 1, Retries), on `base`, its key or token named so it reads no credential from the
 * environment; it still merges `ANTHROPIC_CUSTOM_HEADERS` into every request, which the deployment
 * therefore never sets. A
 * key goes as `x-api-key`. With federation the first token is exchanged now and held in memory
 * alone (`heldToken`), renewed beside the calls in its last two minutes, a call waiting for the
 * renewal, within its own time limit, only in the last 30 seconds, and dropped after a 401; it goes
 * as a bearer, never with a key. The first exchange is made at startup so the first call need not
 * wait for it; when it fails, the failure is logged for `what` and the client is still made, each
 * call asking for a token until one comes, and refused with the exchange's own port error until
 * then (quality api C-5).
 */
export async function claudeClient(
  options: ClaudeOptions,
  { host, what, maxBytes }: { host: string; what: string; maxBytes: number },
): Promise<ClaudeClient> {
  const baseURL = options.url ?? `https://${host}`;
  const common = {
    baseURL,
    maxRetries: 0,
    logLevel: "off",
    // As the vendor client does: a redirect is refused, so a key never follows it elsewhere, and
    // the body is read to `maxBytes` alone, an error's to 64 KB.
    fetch: async (url: string | URL | Request, init?: RequestInit) =>
      cappedResponse(await fetch(url, { ...init, redirect: "error" }), "Claude API", maxBytes),
  } as const;
  if ("key" in options.credentials) {
    const { key, workspaceId } = options.credentials;
    const client = new Anthropic({
      ...common,
      apiKey: key,
      authToken: null,
      ...(workspaceId && { defaultHeaders: { "anthropic-workspace-id": workspaceId } }),
    });
    const keyed = { api: client, drop: () => undefined };
    return async () => keyed;
  }
  const { federation } = options.credentials;
  const metadataUrl = options.metadataUrl ?? "http://metadata.google.internal";
  const held = heldToken(() => exchange(federation, baseURL, metadataUrl), {
    advisoryMs: RENEW_WITHIN_MS,
    mandatoryMs: SERVES_UNTIL_MS,
    clock,
  });
  await held.get().catch((error: Error) => {
    (options.log ?? console.error)(
      `No token yet for ${what}: each call asks for one until it comes. ${error.message}`,
    );
  });
  // Each call names the token it holds (below).
  const client = new Anthropic({ ...common, apiKey: null, authToken: null });
  const late = (d: Deadline) => () =>
    new PortError("timeout", `The ${EXCHANGE} did not answer within ${d.timeoutMs} ms.`);
  return async (deadline) => {
    const authToken = await until(deadline, late(deadline), held.get());
    return { api: client.withOptions({ authToken }), drop: () => held.drop() };
  };
}

/** An SDK failure that is not the deadline's as the port's error; `malformed` for one that does not parse. */
function refusalOf(
  error: unknown,
  late: () => PortError,
  malformed: () => PortError,
  drop: () => void,
): PortError {
  if (error instanceof PortError) return error;
  // The SDK wraps an error its stream's body raised, such as the byte cap's.
  const cause = (error as Error | undefined)?.cause;
  if (cause instanceof PortError) return cause;
  // The SDK's own timer, or an abort, whichever fired before the deadline's: the time limit.
  if (error instanceof APIConnectionTimeoutError || error instanceof APIUserAbortError)
    return late();
  if (error instanceof SyntaxError) return malformed();
  if (!(error instanceof APIError))
    return new PortError("provider_error", "The Claude API could not be reached.");
  const { status } = error;
  if (status === undefined)
    return new PortError("provider_error", "The Claude API stopped with an error.");
  if (status === 401) drop();
  return statusRefusal(codeOfStatus(status), `The Claude API answered ${status}.`, {
    status,
    headers: error.headers ?? new Headers(),
  });
}

/**
 * One request within `deadline` on the client for it, its failures as the port's: past the time
 * limit or the caller's stop, `timeout`; a status other than 2xx by `codeOfStatus` with the wait it
 * names, a 401 dropping a held token; any other failure of the SDK's `provider_error`, and an
 * answer that does not parse as `malformed`. No message carries a body Anthropic sent.
 */
export async function within<T>(
  clientFor: ClaudeClient,
  deadline: Deadline,
  finish: string,
  malformed: () => PortError,
  call: (client: Anthropic) => Promise<T>,
): Promise<T> {
  const late = () =>
    new PortError("timeout", `The Claude API did not ${finish} within ${deadline.timeoutMs} ms.`);
  const { api, drop } = await clientFor(deadline);
  let answered: T;
  try {
    answered = await until(deadline, late, call(api));
  } catch (error) {
    throw error instanceof PortError || !deadline.signal.aborted
      ? refusalOf(error, late, malformed, drop)
      : late();
  }
  // The SDK answers a body that is not JSON as its text.
  if (typeof answered !== "object" || answered === null) throw malformed();
  return answered;
}

/**
 * Refuses a reply that another model or region served, and answers a refusal as `refused`: a
 * billed answer that repeats on retry, so terminal (ADR 0009, section 2).
 */
export function servedBy(raw: Message, pinned: { model: string; region: string }): void {
  const failed = (what: string) => new PortError("provider_error", `The Claude API ${what}.`);
  if (raw.model !== pinned.model) throw failed("answered for another model");
  if (raw.usage?.inference_geo !== pinned.region)
    throw failed(`did not answer from region ${pinned.region}`);
  if (raw.stop_reason === "refusal")
    throw new ModelRefusal("The Claude API refused to answer.", raw.stop_details?.category ?? null);
}
