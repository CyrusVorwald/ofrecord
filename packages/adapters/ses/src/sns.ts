import { createVerify, X509Certificate } from "node:crypto";
import { PortError, vendorClient } from "@ofrecord/ports";

/**
 * Amazon SNS message signatures (https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html):
 * SignatureVersion 2 only (SHA256withRSA), the signing certificate fetched over https from
 * `sns.<region>.amazonaws.com` alone and inside its validity, the topic pinned, and the string
 * to sign built from the message's own fields in AWS's order. Anything else is refused.
 *
 * SNS treats every 4xx answer but 429 as final and discards the message
 * (https://docs.aws.amazon.com/sns/latest/dg/sns-message-delivery-retries.html), so `unauthorized`
 * is kept for a message that is not SNS's. When OfRecord itself cannot judge one, because the
 * certificate could not be read or the topic still signs with version 1, the answer is
 * `provider_error`, which the API answers 503 so SNS tries again.
 */
export interface SnsMessage {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation";
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
}

const types = ["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"];

/** The fields AWS signs, in its order, each as `name\nvalue\n`. */
const signedFields = (m: SnsMessage) =>
  m.Type === "Notification"
    ? [
        "Message",
        "MessageId",
        ...(m.Subject !== undefined ? ["Subject"] : []),
        "Timestamp",
        "TopicArn",
        "Type",
      ]
    : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];

/** A signed field's value, by name, read as the message holds it. */
const fieldOf = (m: SnsMessage, f: string): string => {
  const value: unknown = Object.getOwnPropertyDescriptor(m, f)?.value;
  return typeof value === "string" ? value : "";
};

export const stringToSign = (m: SnsMessage) =>
  signedFields(m)
    .map((f) => `${f}\n${fieldOf(m, f)}\n`)
    .join("");

/** An address on SNS's own host for the region, over https: a certificate's or a subscription's. */
export function snsAddress(value: string | undefined, region: string): URL | null {
  const url = URL.parse(value ?? "");
  return url &&
    url.protocol === "https:" &&
    url.host === `sns.${region}.amazonaws.com` &&
    !url.username &&
    !url.password
    ? url
    : null;
}

/** A message's shape, or a refusal that it is not one. */
export function parseSns(body: unknown): SnsMessage {
  const m = body as Partial<SnsMessage> | null;
  const text = (v: unknown) => typeof v === "string" && v.length > 0;
  if (
    !m ||
    typeof m !== "object" ||
    !types.includes(String(m.Type)) ||
    ![
      m.MessageId,
      m.TopicArn,
      m.Timestamp,
      m.Signature,
      m.SigningCertURL,
      m.SignatureVersion,
    ].every(text) ||
    typeof m.Message !== "string"
  ) {
    throw new PortError("invalid_input", "The report is not an SNS message.");
  }
  return m as SnsMessage;
}

const refuse = (why: string) => new PortError("unauthorized", `The report is not from SNS: ${why}`);
const unreadable = (why: string, cause?: unknown) =>
  new PortError("provider_error", `The report could not be checked yet: ${why}`, { cause });

/**
 * The certificate's address, or why the message is refused before anything is fetched. A message
 * for the pinned topic signed with version 1 is the topic's setting, not a forgery's sign
 * (docs/deployment-profiles.md, Email: set `SignatureVersion=2`), so it is answered as one to try
 * again, never discarded while the operator fixes the topic.
 */
function certificateUrl(message: SnsMessage, options: { region: string; topicArn: string }): URL {
  if (message.TopicArn !== options.topicArn) throw refuse("another topic.");
  if (message.SignatureVersion !== "2")
    throw unreadable("the topic signs with version 1; set its SignatureVersion to 2.");
  const url = snsAddress(message.SigningCertURL, options.region);
  if (!url?.pathname.endsWith(".pem")) throw refuse("its certificate is not on SNS's host.");
  return url;
}

/** How many signing certificates are kept at once. */
const MAX_CERTIFICATES = 16;
/** How old a message may be: SNS retries a notification for at most an hour by default. */
const MAX_AGE_MS = 60 * 60_000;

export interface SnsVerifier {
  /**
   * Refuses `unauthorized` unless the message is signed by SNS for the pinned topic, and
   * `provider_error` when it cannot tell yet: the certificate could not be read, or the topic
   * signs with version 1.
   */
  verify(message: SnsMessage): Promise<void>;
}

export function snsVerifier(options: {
  region: string;
  topicArn: string;
  fetch: typeof fetch;
  now: () => Date;
}): SnsVerifier {
  // SNS signs with a few certificates at a time, so a handful are kept, the oldest dropped first,
  // keyed by host and path alone so a query cannot grow the cache (static review, SNS).
  const certificates = new Map<string, Promise<X509Certificate>>();
  const sns = vendorClient({
    who: "SNS certificate service",
    timeoutMs: 10_000,
    fetch: options.fetch,
    refusal: () => "provider_error",
  });
  const certificate = (url: URL) => {
    const key = `${url.host}${url.pathname}`;
    let found = certificates.get(key);
    if (!found) {
      found = (async () => {
        const answered = await sns.ok(`https://${key}`).catch((cause: unknown) => {
          throw unreadable((cause as Error).message, cause);
        });
        return new X509Certificate(answered.bytes);
      })();
      // A failed read is tried again next time rather than remembered.
      found.catch(() => certificates.delete(key));
      certificates.set(key, found);
      if (certificates.size > MAX_CERTIFICATES)
        certificates.delete(certificates.keys().next().value as string);
    }
    return found;
  };
  return {
    async verify(message) {
      const url = certificateUrl(message, options);
      // A message SNS signed long ago is a replay, whatever its signature (static review, SNS).
      const age = options.now().getTime() - Date.parse(message.Timestamp);
      if (!(Math.abs(age) <= MAX_AGE_MS)) throw refuse("it is more than an hour old.");
      const cert = await certificate(url).catch((cause) => {
        throw cause instanceof PortError
          ? cause
          : unreadable("its certificate could not be read.", cause);
      });
      const now = options.now().getTime();
      if (now < Date.parse(cert.validFrom) || now > Date.parse(cert.validTo)) {
        throw refuse("its certificate is not in force.");
      }
      const verifier = createVerify("RSA-SHA256");
      verifier.update(stringToSign(message), "utf8");
      if (!verifier.verify(cert.publicKey, message.Signature, "base64"))
        throw refuse("the signature does not match.");
    },
  };
}
