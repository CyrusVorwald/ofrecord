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
}

/** The body as text, refused past `MAX_BODY_BYTES`; the request's signal still applies. */
async function cappedText(response: Response, who: string): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES)
      throw new PortError("provider_error", `The ${who} answered a body over 1 MB.`);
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
  { who, timeoutMs, signal = AbortSignal.timeout(timeoutMs) }: FetchLimits,
): Promise<string> {
  const failed = (what: string) => new PortError("provider_error", `The ${who} ${what}.`);
  try {
    const response = await fetch(url, { ...init, redirect: "error", signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw failed(`answered ${response.status}`);
    }
    return await cappedText(response, who);
  } catch (error) {
    if (error instanceof PortError) throw error;
    if ((error as Error).name === "TimeoutError")
      throw new PortError("timeout", `The ${who} did not answer within ${timeoutMs} ms.`);
    if (String((error as Error).cause).includes("redirect")) throw failed("redirected");
    throw failed("could not be reached");
  }
}
