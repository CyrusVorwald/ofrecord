import {
  type EmailAddress,
  type EmailPort,
  type OutboundEmail,
  PortError,
  simulatedFailure,
  textOf,
  vendorClient,
} from "@ofrecord/ports";

/**
 * Mailpit, the development mail sink. Sends through its HTTP API rather than SMTP so the adapter is a
 * single request. Mail to a simulated failure's domain (`simulatedFailureDomains`) is refused with
 * that failure and never reaches Mailpit, as a provider refuses an address it knows bounces.
 */
export interface MailpitOptions {
  /** Base URL of the Mailpit HTTP API, such as http://localhost:8025. */
  url: string;
  from: EmailAddress;
  fetch?: typeof fetch;
}

const trim = (url: string) => url.replace(/\/+$/, "");
const address = (a: EmailAddress) => ({ Email: a.address, ...(a.name ? { Name: a.name } : {}) });

export function mailpitEmail({ url, from, fetch: fetchFn = fetch }: MailpitOptions): EmailPort {
  const base = trim(url);
  // A service that accepts the connection and stalls is given up on, like one that is down.
  const mailpit = vendorClient({
    who: "mail service",
    timeoutMs: 10_000,
    fetch: fetchFn,
    refusal: () => "provider_error",
  });
  return {
    async send(message: OutboundEmail) {
      if (message.to.length === 0) {
        throw new PortError("provider_error", "The message names no recipient.");
      }
      const refused = simulatedFailure(message);
      if (refused) return refused;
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
    },
  };
}
