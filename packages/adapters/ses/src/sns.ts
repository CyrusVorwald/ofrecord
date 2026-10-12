import { createVerify, X509Certificate } from "node:crypto";
import { PortError } from "@ofrecord/ports";

/**
 * Amazon SNS message signatures (https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html):
 * SignatureVersion 2 only (SHA256withRSA), the signing certificate fetched over https from
 * `sns.<region>.amazonaws.com` alone and inside its validity, the topic pinned, and the string
 * to sign built from the message's own fields in AWS's order. Anything else is refused.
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

export const stringToSign = (m: SnsMessage) =>
  signedFields(m)
    .map((f) => `${f}\n${String((m as unknown as Record<string, unknown>)[f] ?? "")}\n`)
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

/** The certificate's address, or why the message is refused before anything is fetched. */
function certificateUrl(
  message: SnsMessage,
  options: { region: string; topicArn: string },
): URL | string {
  if (message.TopicArn !== options.topicArn) return "another topic.";
  if (message.SignatureVersion !== "2") return "only SignatureVersion 2 is taken.";
  const url = snsAddress(message.SigningCertURL, options.region);
  return url?.pathname.endsWith(".pem") ? url : "its certificate is not on SNS's host.";
}

export interface SnsVerifier {
  /** Refuses `unauthorized` unless the message is signed by SNS for the pinned topic. */
  verify(message: SnsMessage): Promise<void>;
}

export function snsVerifier(options: {
  region: string;
  topicArn: string;
  fetch: typeof fetch;
  now: () => Date;
}): SnsVerifier {
  const certificates = new Map<string, Promise<X509Certificate>>();
  const refuse = (why: string) =>
    new PortError("unauthorized", `The report is not from SNS: ${why}`);
  const certificate = (url: URL) => {
    const key = url.toString();
    let found = certificates.get(key);
    if (!found) {
      found = (async () => {
        const response = await options.fetch(url, { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) throw refuse("its certificate could not be read.");
        return new X509Certificate(await response.text());
      })();
      // A failed read is tried again next time rather than remembered.
      found.catch(() => certificates.delete(key));
      certificates.set(key, found);
    }
    return found;
  };
  return {
    async verify(message) {
      const url = certificateUrl(message, options);
      if (typeof url === "string") throw refuse(url);
      const cert = await certificate(url).catch((cause) => {
        throw cause instanceof PortError ? cause : refuse("its certificate could not be read.");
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
