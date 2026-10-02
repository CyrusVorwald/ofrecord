/**
 * The read side of the Mailpit inbox over its HTTP API, as the local adapter reads it. The web app
 * may not import adapters, so the few calls the tests need are repeated here. Nothing here deletes
 * mail: each run finds its own message by a marker instead.
 */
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

const trim = (url: string) => url.replace(/\/+$/, "");

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Mailpit answered ${response.status} for ${url}: ${await response.text()}`);
  }
  return (await response.json()) as T;
}

/** Mailpit search syntax, such as `to:approver@example.com e2e1234abcd`. */
export async function search(url: string, query: string): Promise<MailpitSummary[]> {
  const found = await read<{ messages: MailpitSummary[] | null }>(
    `${trim(url)}/api/v1/search?query=${encodeURIComponent(query)}`,
  );
  return found.messages ?? [];
}

export function message(url: string, id: string): Promise<MailpitMessage> {
  return read<MailpitMessage>(`${trim(url)}/api/v1/message/${encodeURIComponent(id)}`);
}

export function headers(url: string, id: string): Promise<Record<string, string[]>> {
  return read<Record<string, string[]>>(
    `${trim(url)}/api/v1/message/${encodeURIComponent(id)}/headers`,
  );
}

/** One CSS property or HTML element caniemail finds some client does not fully support. */
export interface MailpitWarning {
  Slug: string;
  Title: string;
}

/** Mailpit's report of a message's HTML against caniemail's data. */
export function htmlCheck(url: string, id: string): Promise<{ Warnings: MailpitWarning[] }> {
  return read<{ Warnings: MailpitWarning[] }>(
    `${trim(url)}/api/v1/message/${encodeURIComponent(id)}/html-check`,
  );
}
