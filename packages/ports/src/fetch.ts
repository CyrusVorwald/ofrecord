import { PortError, type PortErrorCode, ProviderRefusal } from "./errors.ts";
import { isJsonObject, type JsonObject } from "./json.ts";

/** The most a body an adapter reads may hold, unless its client or the call says otherwise. */
const MAX_BODY_BYTES = 1024 * 1024;
/**
 * The most of a refusal's body that is read: a provider's error fits in a few kilobytes, and an
 * error page longer than this is cut, never refused, so its status and wait still reach the caller.
 */
const MAX_REFUSAL_BYTES = 64 * 1024;

/** A provider's answer, any status, its body read whole within the call's limits. */
export interface Answered {
  status: number;
  headers: Headers;
  bytes: Uint8Array;
  /** The body as UTF-8 text. */
  text(): string;
  /** The body as a JSON object, `{}` when it is empty; anything else is `provider_error`. */
  json(): JsonObject;
}

/**
 * The port's code for a status other than 2xx, and the provider's own error code when the refusal
 * reads one (`MessageWritesBlocked`), which the message names after the status; never its message.
 */
type Refusal = (answered: Answered) => PortErrorCode | { code: PortErrorCode; vendorCode?: string };

/** The limits one call may set in place of its client's: a transcript may hold five megabytes. */
interface CallLimits {
  timeoutMs?: number;
  maxBytes?: number;
  /** `false` when the call is already a second try, so it never waits in place on top of it. */
  waitOnce?: false;
}

interface VendorClientOptions {
  /** What the message calls the other side: "The {who} answered 500." */
  who: string;
  /** How long one request may take, its body read included. */
  timeoutMs: number;
  /** The most a body may hold, 1 MB when absent. */
  maxBytes?: number;
  /** Tests answer here without a network; `globalThis.fetch` when absent. */
  fetch?: typeof fetch;
  /** The code a status other than 2xx is; `codeOfStatus` when absent. */
  refusal?: Refusal;
  /**
   * Tries once more in place after a `rate_limited` refusal or a 503 whose `Retry-After` names a
   * wait of at most `maxWaitMs` (ADR 0006, section 1, Retries): the request was certainly not
   * processed and the wait fits the caller's deadline. A refusal naming no wait, or a longer one,
   * goes to the job. The second try has its own time limit.
   */
  waitOnce?: { maxWaitMs: number };
}

/**
 * The code a status other than 2xx is when the provider says nothing more, as Stripe's and
 * Anthropic's SDKs read one: 429 `rate_limited`; 401 and 403 `access_revoked`, since the key or
 * token no longer works; 400, 404, 413 and 422 `invalid_request`, which the provider will not take
 * as sent; 408, 5xx (529 among them) and the rest `provider_error`.
 */
export function codeOfStatus(status: number): PortErrorCode {
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) return "access_revoked";
  if ([400, 404, 413, 422].includes(status)) return "invalid_request";
  return "provider_error";
}

/**
 * A `Retry-After` header's wait in milliseconds, as delay-seconds or an HTTP date (RFC 9110,
 * section 10.2.3), never below 0; undefined when the header is absent or does not parse. Each
 * caller caps it as its own schedule allows.
 */
export function retryAfterMs(
  value: string | null | undefined,
  now: Date = new Date(),
): number | undefined {
  const said = value?.trim();
  if (!said) return undefined;
  if (/^\d{1,10}$/.test(said)) return Number(said) * 1000;
  // An HTTP date names its day, so a bare number of another shape is not one.
  const ms = /^[a-z]{3}/i.test(said) ? Date.parse(said) - now.getTime() : Number.NaN;
  return Number.isFinite(ms) ? Math.max(ms, 0) : undefined;
}

const sizeOf = (bytes: number) => {
  if (bytes >= 1_000_000) return `${Math.round(bytes / 1_000_000)} MB`;
  return bytes >= 1000 ? `${Math.round(bytes / 1000)} KB` : `${bytes} bytes`;
};

/**
 * One request and its whole body, any status: a redirect is refused; the time limit, which covers
 * the body's read, is `timeout`; a 2xx body past `maxBytes` and every other failure
 * `provider_error`. A refusal's body is read up to `MAX_REFUSAL_BYTES` and the rest left unread.
 */
async function request(
  url: string | URL,
  init: RequestInit,
  limits: FetchCallLimits,
  signal: AbortSignal = AbortSignal.timeout(limits.timeoutMs),
): Promise<Answered> {
  const failure = failureOf(limits, signal);
  try {
    const response = await fetched(url, init, limits, signal);
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body ?? []) chunks.push(chunk);
    // Buffer.concat makes the one copy; the decoder reads it in place.
    return answeredOf(response, Buffer.concat(chunks), limits.who);
  } catch (error) {
    throw failure(error);
  }
}

/** A response and its body read, as `Answered`. */
function answeredOf(response: Response, bytes: Uint8Array, who: string): Answered {
  let parsed: JsonObject | undefined;
  // The BOM kept, as Buffer.toString keeps it.
  const text = () => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  return {
    status: response.status,
    headers: response.headers,
    bytes,
    text,
    json() {
      if (parsed) return parsed;
      const body = text();
      let value: unknown;
      try {
        value = body.trim() ? JSON.parse(body) : {};
      } catch {}
      if (!isJsonObject(value))
        throw new PortError(
          "provider_error",
          `The ${who} answered a body that is not a JSON object.`,
        );
      parsed = value;
      return value;
    },
  };
}

type FetchCallLimits = { who: string; timeoutMs: number; maxBytes: number; fetch: typeof fetch };

/** The port's error for a call that failed: its time limit, a redirect, or no answer at all. */
const failureOf =
  ({ who, timeoutMs }: FetchCallLimits, signal: AbortSignal) =>
  (error: unknown): PortError => {
    if (error instanceof PortError) return error;
    if (signal.aborted || (error as Error).name === "TimeoutError")
      return new PortError("timeout", `The ${who} did not answer within ${timeoutMs} ms.`);
    if (String((error as Error).cause).includes("redirect"))
      return new PortError("provider_error", `The ${who} redirected.`);
    return new PortError("provider_error", `The ${who} could not be reached.`);
  };

/** One request's response, its body capped (`cappedResponse`); redirects are refused. */
const fetched = async (
  url: string | URL,
  init: RequestInit,
  limits: FetchCallLimits,
  signal: AbortSignal,
) =>
  cappedResponse(
    await limits.fetch(url, { ...init, redirect: "error", signal }),
    limits.who,
    limits.maxBytes,
  );

/**
 * A 2xx response's body as a stream, never read whole here (runtime audit R2-9): capped as `request`
 * caps a body, the call's time limit covering the reading too, and any failure while it is read a
 * `PortError` as `request` names it.
 */
function portBody(
  body: ReadableStream<Uint8Array>,
  failure: (error: unknown) => PortError,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        controller.error(failure(error));
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

/** The signal one call ends at: its time limit, or the caller's stop when it gives one. */
export const deadlineSignal = (timeoutMs: number, stop?: AbortSignal): AbortSignal => {
  const own = AbortSignal.timeout(timeoutMs);
  return stop ? AbortSignal.any([own, stop]) : own;
};

/**
 * `response` with its body capped as the vendor client caps every body it reads: a 2xx body past
 * `maxBytes` errors with `provider_error` naming `who`, and a refusal's body is cut at
 * `MAX_REFUSAL_BYTES`, never refused, so its status and wait still reach the caller. For a client
 * that reads the body itself, such as a vendor's SDK.
 */
export function cappedResponse(response: Response, who: string, maxBytes: number): Response {
  if (!response.body) return response;
  const cap = response.ok ? maxBytes : MAX_REFUSAL_BYTES;
  let size = 0;
  const counted = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size <= cap) return controller.enqueue(chunk);
      if (response.ok)
        return controller.error(
          new PortError("provider_error", `The ${who} answered a body over ${sizeOf(cap)}.`),
        );
      // The rest of a refusal's body is left unread.
      controller.enqueue(chunk.subarray(0, chunk.byteLength - (size - cap)));
      controller.terminate();
    },
  });
  return new Response(response.body.pipeThrough(counted), response);
}

const succeeded = (answered: Answered) => answered.status >= 200 && answered.status < 300;

/**
 * The one way an adapter calls a service outside the process (ADR 0006, section 1, Retries): a
 * client per service, its time limit per request and its body cap, either of which one call may
 * set again. `answer` answers any status; `ok` refuses a status other than 2xx as `refused` does,
 * the code from `refusal`, carrying the status and the wait `Retry-After` names. The client tries
 * again only as `waitOnce` allows; anything else is the job's. No message carries the body, a key,
 * or a token.
 */
export function vendorClient(options: VendorClientOptions) {
  const { who, refusal = (a: Answered) => codeOfStatus(a.status) } = options;
  const limitsOf = (call: CallLimits): FetchCallLimits => ({
    who,
    timeoutMs: call.timeoutMs ?? options.timeoutMs,
    maxBytes: call.maxBytes ?? options.maxBytes ?? MAX_BODY_BYTES,
    fetch: options.fetch ?? fetch,
  });
  const answer = (url: string | URL, init: RequestInit = {}, call: CallLimits = {}) =>
    request(url, init, limitsOf(call));
  const refused = (answered: Answered, more: { triedAgain?: true } = {}) => {
    const read = refusal(answered);
    const { code, vendorCode } = typeof read === "string" ? { code: read } : read;
    const said = `The ${who} answered ${answered.status}${vendorCode ? ` ${vendorCode}` : ""}.`;
    return statusRefusal(code, said, answered, more);
  };
  /** Whether a refusal is one to wait out here: certainly not processed, and a short wait named. */
  const waitable = (error: ProviderRefusal) =>
    options.waitOnce !== undefined &&
    (error.code === "rate_limited" || error.status === 503) &&
    error.retryAfterMs !== undefined &&
    error.retryAfterMs <= options.waitOnce.maxWaitMs;
  const ok = async (
    url: string | URL,
    init: RequestInit = {},
    call: CallLimits = {},
  ): Promise<Answered> => {
    const answered = await answer(url, init, call);
    if (succeeded(answered)) return answered;
    const error = refused(answered);
    if (call.waitOnce === false || !waitable(error)) throw error;
    await new Promise((done) => setTimeout(done, error.retryAfterMs));
    const again = await answer(url, init, call);
    if (succeeded(again)) return again;
    // Said on the refusal, so a caller that would try once more (`withToken`) does not stack on it.
    throw refused(again, { triedAgain: true });
  };
  /**
   * A 2xx answer's body as a stream, for bytes too large to hold, such as a file's: refused as `ok`
   * refuses a status other than 2xx, without waiting in place.
   */
  const stream = async (
    url: string | URL,
    init: RequestInit = {},
    call: CallLimits = {},
  ): Promise<{ headers: Headers; body: ReadableStream<Uint8Array> }> => {
    const limits = limitsOf(call);
    const signal = AbortSignal.timeout(limits.timeoutMs);
    const failure = failureOf(limits, signal);
    const response = await fetched(url, init, limits, signal).catch((error: unknown) => {
      throw failure(error);
    });
    if (response.ok)
      return {
        headers: response.headers,
        body: portBody(response.body ?? new Blob([]).stream(), failure),
      };
    const bytes = new Uint8Array(await new Response(response.body).arrayBuffer());
    throw refused(answeredOf(response, bytes, who));
  };
  return { answer, ok, stream, refused: (answered: Answered) => refused(answered) };
}

/** The refusal of an answer with a status other than 2xx, with the wait its `Retry-After` names. */
export function statusRefusal(
  code: PortErrorCode,
  message: string,
  { status, headers }: Pick<Answered, "status" | "headers">,
  more: { triedAgain?: true } = {},
): ProviderRefusal {
  const wait = retryAfterMs(headers.get("retry-after"));
  return new ProviderRefusal(code, message, {
    status,
    ...(wait === undefined ? {} : { retryAfterMs: wait }),
    ...more,
  });
}

interface FetchLimits {
  /** What the message calls the other side: "The {who} answered 500." */
  who: string;
  /** The time limit the message names. */
  timeoutMs: number;
  /** The deadline the request is aborted at; one of `timeoutMs` from now when left out. */
  signal?: AbortSignal;
  /** The error a status other than 2xx is; `provider_error` naming the status when it answers none. */
  refusal?: (answered: { status: number; headers: Headers; body: string }) => PortError | undefined;
  maxBytes?: number;
}

/**
 * One request and its body as text, on the vendor client's core, for the adapters not yet moved to
 * `vendorClient`: Slack alone. It goes once Slack moves.
 */
export async function boundedFetch(
  url: string,
  init: RequestInit,
  { who, timeoutMs, signal, refusal, maxBytes = MAX_BODY_BYTES }: FetchLimits,
): Promise<string> {
  const answered = await request(url, init, { who, timeoutMs, maxBytes, fetch }, signal);
  if (succeeded(answered)) return answered.text();
  const { status, headers } = answered;
  throw (
    refusal?.({ status, headers, body: answered.text() }) ??
    statusRefusal("provider_error", `The ${who} answered ${status}.`, answered)
  );
}
