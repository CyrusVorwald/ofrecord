import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  type DeliveryReport,
  deliveryFailures,
  type EmailAddress,
  type EmailPort,
  isJsonObject,
  type OutboundEmail,
  PortError,
  simulatedFailure,
  textOf,
  vendorClient,
} from "@ofrecord/ports";

/**
 * Mailpit, the development mail sink. Sends through its HTTP API rather than SMTP so the adapter is a
 * single request. Mail to a simulated failure's domain (`simulatedFailure`) never reaches Mailpit.
 * The one told at send is refused there; the rest are taken with an id of their own and reported a
 * moment later to the API's own `/hooks/email`, signed, as SES takes mail to its mailbox simulator
 * and reports through SNS, so the dev profile and its tests reach the path production takes.
 */
export interface MailpitOptions {
  /** Base URL of the Mailpit HTTP API, such as http://localhost:8025. */
  url: string;
  from: EmailAddress;
  fetch?: typeof fetch;
  /**
   * Where a simulated failure is reported: the API's delivery report hook, and the secret each
   * report is signed with (HMAC-SHA256 of the body), which only reports it signed carry. A report
   * goes `delayMs` after the send (2 s when absent), past the transaction that records the send.
   */
  reports: { to: string; secret: string; delayMs?: number };
}

/** The header a report's signature travels in: `v1=` and the HMAC's hex. */
const SIGNATURE = "x-ofrecord-signature";

const trim = (url: string) => url.replace(/\/+$/, "");
const address = (a: EmailAddress) => ({ Email: a.address, ...(a.name ? { Name: a.name } : {}) });

export function mailpitEmail({ url, from, fetch: fetchFn, reports }: MailpitOptions): EmailPort {
  const base = trim(url);
  // A service that accepts the connection and stalls is given up on, like one that is down.
  const mailpit = vendorClient({
    who: "mail service",
    timeoutMs: 10_000,
    ...(fetchFn ? { fetch: fetchFn } : {}),
    refusal: () => "provider_error",
  });
  const hook = vendorClient({
    who: "delivery report hook",
    timeoutMs: 10_000,
    ...(fetchFn ? { fetch: fetchFn } : {}),
  });
  const signatureOf = (body: string) =>
    `v1=${createHmac("sha256", reports.secret).update(body).digest("hex")}`;

  /** Posts a report to the hook; one that does not arrive is shown by the hook's access line. */
  function report(failure: Omit<DeliveryReport, "at">) {
    const body = JSON.stringify({ ...failure, at: new Date().toISOString() });
    const post = () =>
      hook
        .ok(reports.to, {
          method: "POST",
          headers: { "content-type": "application/json", [SIGNATURE]: signatureOf(body) },
          body,
        })
        .catch(() => {});
    setTimeout(post, reports.delayMs ?? 2000).unref();
  }

  /** The message through Mailpit's send API, answering the id Mailpit kept it under. */
  async function delivered(message: OutboundEmail) {
    const answered = await mailpit.ok(`${base}/api/v1/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        From: address(message.fromName ? { ...from, name: message.fromName } : from),
        ...(message.replyTo ? { ReplyTo: [address(message.replyTo)] } : {}),
        To: message.to.map(address),
        Subject: message.subject,
        Text: message.text,
        HTML: message.html,
        ...(message.headers ? { Headers: message.headers } : {}),
      }),
    });
    const id = textOf(answered.json().ID);
    if (!id) throw new PortError("provider_error", "The mail service answered no message id.");
    return { providerMessageId: id };
  }

  /** A report's body, once its signature holds. */
  async function signedBody(request: Request): Promise<string> {
    const body = await request.text();
    const given = Buffer.from(request.headers.get(SIGNATURE) ?? "");
    const expected = Buffer.from(signatureOf(body));
    if (given.byteLength !== expected.byteLength || !timingSafeEqual(given, expected))
      throw new PortError("unauthorized", "The report is not the mail stand-in's.");
    return body;
  }

  return {
    async send(message: OutboundEmail) {
      if (message.to.length === 0) {
        throw new PortError("provider_error", "The message names no recipient.");
      }
      const simulated = simulatedFailure(message);
      if (!simulated) return delivered(message);
      if (simulated.atSend)
        return { refused: simulated.failure, permanent: simulated.permanent, said: simulated.said };
      const providerMessageId = `simulated-${randomUUID()}`;
      report({
        providerMessageId,
        ...(message.reference ? { reference: message.reference } : {}),
        failure: simulated.failure,
        permanent: simulated.permanent,
        said: simulated.said,
      });
      return { providerMessageId };
    },
    deliveryReports: {
      read: async (request) => reportsOf(await signedBody(request)),
    },
  };
}

const unreadable = () => new PortError("invalid_input", "The report does not read.");

/** The failure a signed report names, none for one that names no failure. */
function reportsOf(body: string): DeliveryReport[] {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {}
  if (!isJsonObject(value)) throw unreadable();
  const providerMessageId = textOf(value.providerMessageId);
  if (!providerMessageId) throw unreadable();
  const failure = deliveryFailures.find((f) => f === value.failure);
  if (!failure) return [];
  const at = new Date(String(value.at));
  if (typeof value.permanent !== "boolean" || Number.isNaN(at.getTime())) throw unreadable();
  const reference = textOf(value.reference);
  return [
    {
      ...(reference ? { reference } : {}),
      providerMessageId,
      failure,
      permanent: value.permanent,
      said: textOf(value.said) ?? "Simulated.",
      at,
    },
  ];
}
