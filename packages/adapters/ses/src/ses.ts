import {
  type Answered,
  type DeliveryFailure,
  type DeliveryReport,
  type EmailAddress,
  type EmailPort,
  isJsonObject,
  jsonAt,
  type OutboundEmail,
  PortError,
  retryAfterMs,
  type SendResult,
  vendorClient,
} from "@ofrecord/ports";
import { type CredentialSource, refreshing } from "./credentials.ts";
import { type AwsCredentials, signRequest } from "./sigv4.ts";
import { parseSns, type SnsMessage, snsAddress, snsVerifier } from "./sns.ts";

/**
 * Amazon SES, the SaaS profile's email (docs/deployment-profiles.md, Email; owner, 2026-10-11):
 * sends through the SES v2 API, signed with SigV4, and reads the bounce, complaint, and reject
 * events SES publishes through SNS to the API's `/hooks/email`, each SNS signature verified
 * against the pinned topic before anything is read. SES is in AWS GovCloud with FedRAMP High.
 * The message's `reference` travels as an SES message tag and comes back on each event.
 */
export interface SesOptions {
  region: string;
  /**
   * A long-lived key, or a source of credentials that end (the container's or instance's role,
   * `roleCredentials`), read again before each ends.
   */
  credentials: AwsCredentials | CredentialSource;
  from: EmailAddress;
  /** The SNS topic SES publishes this deployment's events to; any other is refused. */
  topicArn: string;
  /** The configuration set that publishes those events, when the identity does not. */
  configurationSet?: string;
  /** SES's API, `https://email.<region>.amazonaws.com` unless a test says otherwise. */
  url?: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

/** The message tag the reference rides under; SES allows letters, digits, `_` and `-` in it. */
const TAG = "ofrecord";
const toTag = (reference: string) => reference.replaceAll(":", "_");
const fromTag = (value: string) => value.replaceAll("_", ":");

/**
 * `"Name" <address>`, the name quoted as RFC 5322 asks, or as an RFC 2047 encoded word when it is
 * not ASCII, which SES requires of a display name (SES v2 `FromEmailAddress`; static review C-9),
 * as nodemailer's `mimeFuncs` encodes one.
 */
const mailbox = (a: EmailAddress) => {
  if (!a.name) return a.address;
  if (/[^\x20-\x7e]/.test(a.name))
    return `=?UTF-8?B?${Buffer.from(a.name, "utf8").toString("base64")}?= <${a.address}>`;
  return `"${a.name.replace(/["\\]/g, (c) => `\\${c}`)}" <${a.address}>`;
};

/** The SES v2 SendEmail body for `message`. */
const bodyOf = (message: OutboundEmail, from: EmailAddress, configurationSet?: string) => ({
  FromEmailAddress: mailbox(message.fromName ? { ...from, name: message.fromName } : from),
  Destination: { ToAddresses: message.to.map(mailbox) },
  ...(message.replyTo ? { ReplyToAddresses: [mailbox(message.replyTo)] } : {}),
  Content: {
    Simple: {
      Subject: { Data: message.subject, Charset: "UTF-8" },
      Body: {
        Text: { Data: message.text, Charset: "UTF-8" },
        Html: { Data: message.html, Charset: "UTF-8" },
      },
      Headers: Object.entries(message.headers ?? {}).map(([Name, Value]) => ({ Name, Value })),
    },
  },
  ...(message.reference ? { EmailTags: [{ Name: TAG, Value: toTag(message.reference) }] } : {}),
  ...(configurationSet ? { ConfigurationSetName: configurationSet } : {}),
});

/** SES's answer: its id, a rejected message as `blocked`, or any other error refused. */
function answerOf(answered: Answered): SendResult {
  let answer: { MessageId?: unknown; message?: unknown; __type?: unknown } = {};
  try {
    answer = answered.json();
  } catch {}
  const type = answered.headers.get("x-amzn-errortype") ?? String(answer.__type ?? "");
  if (type.startsWith("MessageRejected")) {
    // The message was refused, not the address: SES adds nothing to its suppression list for it.
    return {
      refused: "blocked",
      permanent: false,
      said: `MessageRejected: ${String(answer.message ?? "")}`.slice(0, 500),
    };
  }
  const ok = answered.status >= 200 && answered.status < 300;
  if (!ok || typeof answer.MessageId !== "string" || !answer.MessageId) {
    const wait = retryAfterMs(answered.headers.get("retry-after"));
    throw new PortError(
      "provider_error",
      `The mail service answered ${answered.status} ${type.split(":")[0]}.`,
      { status: answered.status, ...(wait === undefined ? {} : { retryAfterMs: wait }) },
    );
  }
  return { providerMessageId: answer.MessageId };
}

interface SesEvent {
  eventType?: string;
  notificationType?: string;
  mail?: { messageId?: string; tags?: Record<string, string[]> };
  bounce?: { bounceType?: string; bounceSubType?: string; timestamp?: string };
  complaint?: {
    timestamp?: string;
    complaintFeedbackType?: string;
    complaintSubType?: string | null;
  };
  reject?: { reason?: string };
}

/** A string at `path`, or undefined. */
const stringAt = (v: unknown, ...path: string[]) => {
  const found = jsonAt(v, ...path);
  return typeof found === "string" ? found : undefined;
};

/**
 * An SES event read field by field, each only when it has the type SES documents, so a body of
 * another shape answers nothing rather than throwing deep inside (static review S4).
 */
function sesEventOf(v: unknown): SesEvent {
  if (!isJsonObject(v))
    throw new PortError("invalid_input", "The report's event is not an object.");
  const tags = jsonAt(v, "mail", "tags");
  const tagged = isJsonObject(tags)
    ? Object.fromEntries(
        Object.entries(tags).filter(
          (e): e is [string, string[]] =>
            Array.isArray(e[1]) && e[1].every((x) => typeof x === "string"),
        ),
      )
    : undefined;
  const subType = jsonAt(v, "complaint", "complaintSubType");
  const optional = <T>(key: string, value: T | undefined) =>
    value === undefined ? {} : { [key]: value };
  return {
    ...optional("eventType", stringAt(v, "eventType")),
    ...optional("notificationType", stringAt(v, "notificationType")),
    ...(isJsonObject(v.mail)
      ? {
          mail: {
            ...optional("messageId", stringAt(v, "mail", "messageId")),
            ...optional("tags", tagged),
          },
        }
      : {}),
    ...(isJsonObject(v.bounce)
      ? {
          bounce: {
            ...optional("bounceType", stringAt(v, "bounce", "bounceType")),
            ...optional("bounceSubType", stringAt(v, "bounce", "bounceSubType")),
            ...optional("timestamp", stringAt(v, "bounce", "timestamp")),
          },
        }
      : {}),
    ...(isJsonObject(v.complaint)
      ? {
          complaint: {
            ...optional("timestamp", stringAt(v, "complaint", "timestamp")),
            ...optional("complaintFeedbackType", stringAt(v, "complaint", "complaintFeedbackType")),
            ...(typeof subType === "string" || subType === null
              ? { complaintSubType: subType }
              : {}),
          },
        }
      : {}),
    ...(isJsonObject(v.reject)
      ? { reject: optional("reason", stringAt(v, "reject", "reason")) }
      : {}),
  };
}

/** Subtypes of a bounce SES never tried to deliver, since an address was on a suppression list or invalid. */
const NEVER_ATTEMPTED = new Set([
  "Suppressed",
  "OnAccountSuppressionList",
  "OnTenantSuppressionList",
  "UnsubscribedRecipient",
  "EmailValidationSuppressed",
]);

/** Soft bounces the receiving server refused for the message itself: its content, an attachment, or its size. */
const REFUSED_CONTENT = new Set(["ContentRejected", "AttachmentRejected", "MessageTooLarge"]);

/**
 * What a bounce means (https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html,
 * Bounce types), and whether it is the address's for good, as SES's own suppression list judges
 * (https://docs.aws.amazon.com/ses/latest/dg/sending-email-suppression-list.html: a hard bounce or
 * a complaint, never a soft bounce). SES reports a soft bounce only once it has stopped retrying,
 * so a Transient bounce is a message not delivered: refused for its content, attachment, or size it
 * is `blocked`, a full mailbox `bounced`, neither permanent. A Transient `General` stays none, since
 * it is as often an out-of-office reply as a failure. An Undetermined bounce is `bounced`, its
 * reason unknown, which SES does not suppress. A Permanent bounce is `bounced`, or `blocked` when
 * SES never tried, the address being on a suppression list; both permanent.
 */
function bounceFailure(
  bounceType: string,
  sub: string,
): { failure: DeliveryFailure; permanent: boolean } | null {
  if (bounceType === "Permanent")
    return { failure: NEVER_ATTEMPTED.has(sub) ? "blocked" : "bounced", permanent: true };
  if (bounceType === "Undetermined") return { failure: "bounced", permanent: false };
  if (bounceType !== "Transient") return null;
  if (REFUSED_CONTENT.has(sub)) return { failure: "blocked", permanent: false };
  return sub === "MailboxFull" ? { failure: "bounced", permanent: false } : null;
}

/**
 * What a complaint means (SES notification contents, Complaint types): a person marking the mail
 * as spam is `complained`; `not-spam`, the mailbox provider saying it is not, is none; and one
 * SES files because the address is on a suppression list (`complaintSubType`) was never sent, so
 * `blocked`.
 */
function complaintFailure(c: NonNullable<SesEvent["complaint"]>): DeliveryFailure | null {
  if (c.complaintSubType && NEVER_ATTEMPTED.has(c.complaintSubType)) return "blocked";
  return c.complaintFeedbackType === "not-spam" ? null : "complained";
}

type Found = { failure: DeliveryFailure; permanent: boolean; said: string; at?: string } | null;

const atOf = (timestamp: string | undefined) => (timestamp ? { at: timestamp } : {});

function bounceOf(bounce: NonNullable<SesEvent["bounce"]>): Found {
  const bounceType = bounce.bounceType ?? "";
  const sub = bounce.bounceSubType ?? "";
  const found = bounceFailure(bounceType, sub);
  return found
    ? { ...found, said: `Bounce: ${bounceType}, ${sub}`, ...atOf(bounce.timestamp) }
    : null;
}

function complaintOf(complaint: NonNullable<SesEvent["complaint"]>): Found {
  const failure = complaintFailure(complaint);
  const kind = complaint.complaintSubType ?? complaint.complaintFeedbackType ?? "abuse";
  // A complaint, and an address SES already suppresses, are the address's for good.
  return failure
    ? { failure, permanent: true, said: `Complaint: ${kind}`, ...atOf(complaint.timestamp) }
    : null;
}

/**
 * The failure an SES event names: a bounce as `bounceFailure` reads it, a complaint as
 * `complaintFailure` does; a reject `blocked`. A delivery, and every other event, is none.
 */
function failureOf(e: SesEvent): Found {
  const type = e.eventType ?? e.notificationType;
  if (type === "Bounce") return e.bounce ? bounceOf(e.bounce) : null;
  if (type === "Complaint") return complaintOf(e.complaint ?? {});
  // A reject is SES refusing this message (a virus), not the address.
  if (type === "Reject")
    return { failure: "blocked", permanent: false, said: `Reject: ${e.reject?.reason ?? ""}` };
  return null;
}

/** A verified SNS notification's SES event, as the port's reports. */
function reportsOf(message: SnsMessage): DeliveryReport[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(message.Message);
  } catch {
    throw new PortError("invalid_input", "The report's event is not JSON.");
  }
  const event = sesEventOf(parsed);
  const found = failureOf(event);
  const messageId = event.mail?.messageId;
  if (!found || !messageId) return [];
  const tag = event.mail?.tags?.[TAG]?.[0];
  const at = new Date(found.at ?? message.Timestamp);
  return [
    {
      ...(tag ? { reference: fromTag(tag) } : {}),
      providerMessageId: messageId,
      failure: found.failure,
      permanent: found.permanent,
      said: found.said.slice(0, 500),
      at: Number.isNaN(at.getTime()) ? new Date(message.Timestamp) : at,
    },
  ];
}

export function sesEmail(options: SesOptions): EmailPort {
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const base = (options.url ?? `https://email.${options.region}.amazonaws.com`).replace(/\/+$/, "");
  const source = options.credentials;
  const credentials = typeof source === "function" ? refreshing(source, now) : async () => source;
  // Every refusal is `provider_error`, as the email port names one.
  const ses = vendorClient({
    who: "mail service",
    timeoutMs: 10_000,
    fetch: fetchFn,
    refusal: () => "provider_error",
  });
  const sns = snsVerifier({
    region: options.region,
    topicArn: options.topicArn,
    fetch: fetchFn,
    now,
  });

  /** Confirms the subscription SNS asked for, on SNS's own host only, once its signature held. */
  const confirm = async (message: SnsMessage) => {
    const url = snsAddress(message.SubscribeURL, options.region);
    if (!url) throw new PortError("unauthorized", "The subscription is not on SNS's host.");
    await ses.ok(url).catch((cause: unknown) => {
      throw new PortError("provider_error", "The subscription could not be confirmed.", { cause });
    });
  };

  return {
    async send(message) {
      if (message.to.length === 0) {
        throw new PortError("provider_error", "The message names no recipient.");
      }
      const url = new URL(`${base}/v2/email/outbound-emails`);
      const body = JSON.stringify(bodyOf(message, options.from, options.configurationSet));
      const headers = signRequest({
        method: "POST",
        url,
        headers: { "content-type": "application/json" },
        body,
        region: options.region,
        service: "ses",
        credentials: await credentials(),
        at: now(),
      });
      return answerOf(await ses.answer(url, { method: "POST", headers, body }));
    },
    deliveryReports: {
      async read(request) {
        let body: unknown;
        try {
          body = JSON.parse(await request.text());
        } catch {
          throw new PortError("invalid_input", "The report is not JSON.");
        }
        const message = parseSns(body);
        await sns.verify(message);
        if (message.Type === "SubscriptionConfirmation") {
          await confirm(message);
          return [];
        }
        return message.Type === "Notification" ? reportsOf(message) : [];
      },
    },
  };
}
