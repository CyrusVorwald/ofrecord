import { createHash, timingSafeEqual } from "node:crypto";
import {
  type DeliveryFailure,
  type DeliveryReport,
  type EmailAddress,
  type EmailPort,
  type OutboundEmail,
  PortError,
  type SendResult,
} from "@ofrecord/ports";

/**
 * Postmark (docs/deployment-profiles.md, Email): sends through its `POST /email` API, and reads the
 * bounce and spam complaint webhooks it posts to the API's `/hooks/email`. Postmark signs no webhook
 * ("Postmark does not currently support HMAC webhook signature verification"); it authenticates one
 * by the HTTP Basic credentials written into the webhook's URL, so the adapter compares those in
 * constant time and refuses anything else. The message's `reference` travels as Postmark metadata
 * and comes back on each report.
 */
export interface PostmarkOptions {
  /** Postmark's API, `https://api.postmarkapp.com` unless a test says otherwise. */
  url?: string;
  serverToken: string;
  from: EmailAddress;
  /** The `user:password` written into the webhook URL in Postmark's settings. */
  webhookCredentials: string;
  /** Postmark's message stream for notices: `outbound`, its transactional default. */
  messageStream?: string;
  fetch?: typeof fetch;
}

/** The metadata key the reference rides under. */
const REFERENCE_KEY = "ofrecord";
/** Postmark's error code for a recipient it marked inactive after a hard bounce or complaint. */
const INACTIVE_RECIPIENT = 406;

/** `"Name" <address>`, quoting the name as RFC 5322 asks. */
const mailbox = (a: EmailAddress) =>
  a.name ? `"${a.name.replace(/["\\]/g, (c) => `\\${c}`)}" <${a.address}>` : a.address;

/** Postmark's bounce types, by name, that mean the person did not get the message. */
const failureOfType: Record<string, DeliveryFailure> = {
  HardBounce: "bounced",
  BadEmailAddress: "bounced",
  DnsError: "bounced",
  ManuallyDeactivated: "bounced",
  Blocked: "blocked",
  DMARCPolicy: "blocked",
  SpamNotification: "blocked",
  SpamComplaint: "complained",
};

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Whether the request carries the webhook's Basic credentials, compared in constant time. */
function authorized(request: Request, credentials: string): boolean {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header.trim());
  const given = match ? Buffer.from(match[1] as string, "base64").toString("utf8") : "";
  return timingSafeEqual(digest(given), digest(credentials)) && credentials !== "";
}

interface PostmarkReport {
  RecordType?: unknown;
  Type?: unknown;
  MessageID?: unknown;
  Metadata?: unknown;
  Description?: unknown;
  BouncedAt?: unknown;
}

/** The failure one webhook body names, or none for a kind that is not a failure. */
function reportOf(body: PostmarkReport): DeliveryReport[] {
  if (typeof body.MessageID !== "string" || !body.MessageID) {
    throw new PortError("invalid_input", "The report names no message.");
  }
  const type = body.RecordType === "SpamComplaint" ? "SpamComplaint" : body.Type;
  const failure =
    body.RecordType === "Bounce" || body.RecordType === "SpamComplaint"
      ? failureOfType[String(type)]
      : undefined;
  if (!failure) return [];
  const metadata = (body.Metadata ?? {}) as Record<string, unknown>;
  const reference = metadata[REFERENCE_KEY];
  const at = new Date(String(body.BouncedAt ?? ""));
  return [
    {
      ...(typeof reference === "string" ? { reference } : {}),
      providerMessageId: body.MessageID,
      failure,
      said: `${String(type)}: ${String(body.Description ?? "")}`.slice(0, 500),
      at: Number.isNaN(at.getTime()) ? new Date() : at,
    },
  ];
}

/** Postmark's message for `message`, from the configured address under the name it gives. */
const bodyOf = (message: OutboundEmail, from: EmailAddress, messageStream: string) => ({
  From: mailbox(message.fromName ? { ...from, name: message.fromName } : from),
  To: message.to.map(mailbox).join(", "),
  ...(message.replyTo ? { ReplyTo: mailbox(message.replyTo) } : {}),
  Subject: message.subject,
  TextBody: message.text,
  HtmlBody: message.html,
  MessageStream: messageStream,
  Headers: Object.entries(message.headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
  ...(message.reference ? { Metadata: { [REFERENCE_KEY]: message.reference } } : {}),
});

/** Postmark's answer: its id, an inactive recipient as a refusal, or any other error refused. */
async function answerOf(response: Response): Promise<SendResult> {
  const answer = (await response.json().catch(() => ({}))) as {
    MessageID?: string;
    ErrorCode?: number;
    Message?: string;
  };
  if (answer.ErrorCode === INACTIVE_RECIPIENT) {
    return { refused: "blocked", said: String(answer.Message ?? "Inactive recipient.") };
  }
  if (!response.ok || answer.ErrorCode || !answer.MessageID) {
    throw new PortError(
      "provider_error",
      `The mail service answered ${response.status} with error ${answer.ErrorCode ?? "none"}.`,
    );
  }
  return { providerMessageId: answer.MessageID };
}

export function postmarkEmail({
  url = "https://api.postmarkapp.com",
  serverToken,
  from,
  webhookCredentials,
  messageStream = "outbound",
  fetch: fetchFn = fetch,
}: PostmarkOptions): EmailPort {
  const base = url.replace(/\/+$/, "");
  return {
    async send(message: OutboundEmail): Promise<SendResult> {
      if (message.to.length === 0) {
        throw new PortError("provider_error", "The message names no recipient.");
      }
      let response: Response;
      try {
        response = await fetchFn(`${base}/email`, {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
            "x-postmark-server-token": serverToken,
          },
          body: JSON.stringify(bodyOf(message, from, messageStream)),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (cause) {
        throw new PortError("provider_error", "The mail service could not be reached.", { cause });
      }
      return answerOf(response);
    },
    deliveryReports: {
      async read(request: Request): Promise<DeliveryReport[]> {
        if (!authorized(request, webhookCredentials)) {
          throw new PortError("unauthorized", "The report is not from the mail service.");
        }
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          throw new PortError("invalid_input", "The report is not JSON.");
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          throw new PortError("invalid_input", "The report is not an object.");
        }
        return reportOf(body as PostmarkReport);
      },
    },
  };
}
