import { createHmac, timingSafeEqual } from "node:crypto";
import { PortError } from "@ofrecord/ports";

/**
 * Slack's request signing (https://docs.slack.dev/authentication/verifying-requests-from-slack):
 * HMAC-SHA256 with the app's signing secret over `v0:{timestamp}:{raw body}`, sent as
 * `X-Slack-Signature: v0=<hex>` beside `X-Slack-Request-Timestamp`. A timestamp more than five
 * minutes from now is refused, so a recorded request cannot be replayed later, and the digests
 * are compared in constant time. Checked before the body is parsed at all.
 */
const WINDOW_SECONDS = 5 * 60;

const refused = (why: string) =>
  new PortError("invalid_token", `The request to Slack's endpoint was refused: ${why}.`);

/** The signature `secret` gives `body` at `timestamp`, as Slack writes it. */
export const signatureOf = (secret: string, timestamp: string, body: string): string =>
  `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;

export function verifySignature(input: {
  secret: string;
  headers: Record<string, string | undefined>;
  body: string;
  now: Date;
}): void {
  const timestamp = input.headers["x-slack-request-timestamp"];
  const signature = input.headers["x-slack-signature"];
  if (!timestamp || !signature) throw refused("it is not signed");
  if (!/^\d{1,12}$/.test(timestamp)) throw refused("its timestamp is not a time");
  const age = Math.abs(Math.floor(input.now.getTime() / 1000) - Number(timestamp));
  if (age > WINDOW_SECONDS)
    throw refused("its timestamp is more than five minutes from now, as a replayed request's is");
  if (!/^v0=[0-9a-f]{64}$/.test(signature)) throw refused("its signature is not one Slack writes");
  const expected = Buffer.from(signatureOf(input.secret, timestamp, input.body));
  if (!timingSafeEqual(expected, Buffer.from(signature)))
    throw refused("its signature does not match the body");
}
