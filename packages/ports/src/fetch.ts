import { PortError } from "./errors.ts";

/** The most a body an adapter reads may hold. */
const MAX_BODY_BYTES = 1024 * 1024;

interface FetchLimits {
  /** What the message calls the other side: "The {who} answered 500." */
  who: string;
  /** The time limit the message names. */
  timeoutMs: number;
  /** The deadline the request is aborted at; one of `timeoutMs` from now when left out. */
  signal?: AbortSignal;
  /**
   * The error a status other than 2xx is, read from the status, the headers, and the body (capped
   * as a 2xx body is), when the adapter tells the provider's refusals apart, such as a conversation
   * gone from one to try again; `provider_error` naming the status when it answers none.
   */
  refusal?: (answered: { status: number; headers: Headers; body: string }) => PortError | undefined;
  /** The most a body may hold, 1 MB when absent: a meeting's transcript may hold five. */
  maxBytes?: number;
}

/** The body as text, refused past `MAX_BODY_BYTES`; the request's signal still applies. */
async function cappedText(
  response: Response,
  who: string,
  maxBytes = MAX_BODY_BYTES,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes)
      throw new PortError(
        "provider_error",
        `The ${who} answered a body over ${Math.round(maxBytes / 1_000_000)} MB.`,
      );
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * One request an adapter makes to a service outside the process, and its body as text. A redirect
 * is refused, as is a status other than 2xx; the deadline passing is `timeout` and every other
 * failure `provider_error`. The message names the status, never the body, a key, or the state.
 */
export async function boundedFetch(
  url: string,
  init: RequestInit,
  { who, timeoutMs, signal = AbortSignal.timeout(timeoutMs), refusal, maxBytes }: FetchLimits,
): Promise<string> {
  const failed = (what: string) => new PortError("provider_error", `The ${who} ${what}.`);
  try {
    const response = await fetch(url, { ...init, redirect: "error", signal });
    if (!response.ok) {
      const { status, headers } = response;
      const said = refusal?.({ status, headers, body: await cappedText(response, who) });
      if (!refusal) await response.body?.cancel();
      throw said ?? failed(`answered ${status}`);
    }
    return await cappedText(response, who, maxBytes);
  } catch (error) {
    if (error instanceof PortError) throw error;
    if ((error as Error).name === "TimeoutError")
      throw new PortError("timeout", `The ${who} did not answer within ${timeoutMs} ms.`);
    if (String((error as Error).cause).includes("redirect")) throw failed("redirected");
    throw failed("could not be reached");
  }
}
