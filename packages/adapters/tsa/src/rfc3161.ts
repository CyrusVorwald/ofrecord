import { randomBytes } from "node:crypto";
import {
  PortError,
  readTimestampResponse,
  type TimestampPort,
  timestampRequest,
} from "@ofrecord/ports";

/**
 * Trusted timestamps from an RFC 3161 authority over HTTP (docs/deployment-profiles.md, Timestamp
 * authority): one TimeStampReq posted as `application/timestamp-query`, with a fresh nonce and the
 * authority's certificate asked for, and its answer verified before it is used: for the digest and
 * the nonce, signed by a certificate issued for timestamps, chaining to the authority certificate
 * the profile pins (`verifyTimestampToken`). That verification, not the transport, is what makes
 * plain HTTP, as most authorities serve, safe: a token from anyone on the path but the pinned
 * authority is refused. The profile lists the one address the adapter may call.
 */
export interface Rfc3161Options {
  /** The authority's address, as the profile lists it. */
  url: string;
  /** The authority certificates the profile pins, DER: its root, or a CA or signer under it. */
  anchors: readonly Uint8Array[];
  /** Default 10 seconds: a package waits on two timestamps. */
  timeoutMs?: number;
  /** Tests answer here without a network. */
  fetch?: typeof fetch;
}

/** The most an answer may hold: a token with its certificate chain is a few kilobytes. */
const MAX_ANSWER_BYTES = 256 * 1024;

export function rfc3161Timestamps(options: Rfc3161Options): TimestampPort {
  const url = new URL(options.url);
  const timeoutMs = options.timeoutMs ?? 10_000;
  const send = options.fetch ?? fetch;
  const failed = (what: string) =>
    new PortError("provider_error", `The timestamp authority ${what}.`);
  const post = async (body: Uint8Array): Promise<Uint8Array> => {
    let response: Response;
    try {
      response = await send(url, {
        method: "POST",
        headers: {
          "content-type": "application/timestamp-query",
          accept: "application/timestamp-reply",
        },
        body: Buffer.from(body),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if ((error as Error).name === "TimeoutError")
        throw new PortError(
          "provider_error",
          `The timestamp authority did not answer within ${timeoutMs} ms.`,
        );
      throw failed("could not be reached");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw failed(`answered ${response.status}`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_ANSWER_BYTES) throw failed("answered more than a timestamp holds");
    return bytes;
  };
  return {
    authority: url.host,
    async timestamp(digest) {
      if (digest.byteLength !== 32) throw failed("is asked only for a SHA-256 digest");
      const nonce = new Uint8Array(randomBytes(8));
      return readTimestampResponse(await post(timestampRequest(digest, nonce)), {
        digest,
        nonce,
        anchors: options.anchors,
      });
    },
  };
}
