import { type EmailAddress, type EmailPort, type OutboundEmail, PortError } from "@ofrecord/ports";

/**
 * Mailpit, the development mail sink. Sends through its HTTP API rather than SMTP so the adapter is a
 * single request, and exposes the inbox so an end-to-end test can read what was sent.
 */
export interface MailpitOptions {
  /** Base URL of the Mailpit HTTP API, such as http://localhost:8025. */
  url: string;
  from: EmailAddress;
  fetch?: typeof fetch;
}

type Fetch = typeof fetch;

const trim = (url: string) => url.replace(/\/+$/, "");
const address = (a: EmailAddress) => ({ Email: a.address, ...(a.name ? { Name: a.name } : {}) });

async function call<T>(fetchFn: Fetch, url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetchFn(url, init);
  } catch (cause) {
    throw new PortError("provider_error", "The mail service could not be reached.", { cause });
  }
  if (!response.ok) {
    throw new PortError(
      "provider_error",
      `The mail service answered ${response.status} ${response.statusText}.`,
    );
  }
  const body = await response.text();
  const isJson = /^application\/json/.test(response.headers.get("content-type") ?? "");
  return (isJson && body ? JSON.parse(body) : undefined) as T;
}

export function mailpitEmail({ url, from, fetch: fetchFn = fetch }: MailpitOptions): EmailPort {
  const base = trim(url);
  return {
    async send(message: OutboundEmail) {
      if (message.to.length === 0) {
        throw new PortError("provider_error", "The message names no recipient.");
      }
      const result = await call<{ ID: string }>(fetchFn, `${base}/api/v1/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          From: address(from),
          To: message.to.map(address),
          Subject: message.subject,
          Text: message.text,
          HTML: message.html,
          ...(message.replyTo ? { ReplyTo: [address(message.replyTo)] } : {}),
          ...(message.headers ? { Headers: message.headers } : {}),
        }),
      });
      return { providerMessageId: result.ID };
    },
  };
}

export interface MailpitAddress {
  Name: string;
  Address: string;
}
export interface MailpitSummary {
  ID: string;
  MessageID: string;
  From: MailpitAddress;
  To: MailpitAddress[];
  Subject: string;
  Created: string;
  Snippet: string;
}
export interface MailpitMessage extends MailpitSummary {
  ReplyTo: MailpitAddress[];
  Text: string;
  HTML: string;
}

/** Read side of the inbox, for tests. */
export function mailpitInbox({ url, fetch: fetchFn = fetch }: { url: string; fetch?: Fetch }) {
  const base = trim(url);
  return {
    async messages(): Promise<MailpitSummary[]> {
      const r = await call<{ messages: MailpitSummary[] }>(fetchFn, `${base}/api/v1/messages`);
      return r.messages;
    },
    message(id: string): Promise<MailpitMessage> {
      return call<MailpitMessage>(fetchFn, `${base}/api/v1/message/${encodeURIComponent(id)}`);
    },
    /** Mailpit search syntax, such as `to:approver@example.com`. */
    async search(query: string): Promise<MailpitSummary[]> {
      const r = await call<{ messages: MailpitSummary[] }>(
        fetchFn,
        `${base}/api/v1/search?query=${encodeURIComponent(query)}`,
      );
      return r.messages;
    },
    async headers(id: string): Promise<Record<string, string[]>> {
      return call<Record<string, string[]>>(
        fetchFn,
        `${base}/api/v1/message/${encodeURIComponent(id)}/headers`,
      );
    },
    async clear(): Promise<void> {
      await call<unknown>(fetchFn, `${base}/api/v1/messages`, { method: "DELETE" });
    },
  };
}
