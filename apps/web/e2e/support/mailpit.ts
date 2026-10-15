import { expect, type Locator, type Page } from "@playwright/test";
import { pollOptions } from "./poll.ts";

/**
 * The read side of the Mailpit inbox over its HTTP API, as the local adapter reads it. The web app
 * may not import adapters, so the few calls the tests need are repeated here. Nothing here deletes
 * mail: each run finds its own message by a marker instead.
 */
interface MailpitAddress {
  Name: string;
  Address: string;
}

export interface MailpitSummary {
  ID: string;
  /** The message's `Message-ID`, one per notice however often it was sent. */
  MessageID: string;
  From: MailpitAddress;
  To: MailpitAddress[];
  Subject: string;
}

export interface MailpitMessage extends MailpitSummary {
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

/** The emailed page's link in a message's text, if it carries one. */
export const magicLink = (text: string) =>
  /(https?:\/\/[^\s<>"]+?\/email\/[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(text)?.[1];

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

/**
 * The one email to `address` for the run `marker`, polled for until Mailpit holds it: the link it
 * carries to the emailed page, and that page's path.
 */
export async function emailedLink(inbox: string, address: string, marker: string, who: string) {
  let hits: MailpitSummary[] = [];
  await expect
    .poll(
      async () => {
        hits = await search(inbox, `to:${address} ${marker}`);
        // A notice sent again carries the same Message-ID and link (DECISIONS.md, outbox).
        return new Set(hits.map((hit) => hit.MessageID)).size;
      },
      { message: `one email to the ${who} for this run`, ...pollOptions },
    )
    .toBe(1);
  const link = magicLink((await message(inbox, (hits[0] as MailpitSummary).ID)).Text);
  expect(link, "the email text carries the magic link").toBeTruthy();
  return { link: link as string, secretPath: new URL(link as string).pathname };
}

/** Presses `button` on the emailed page at `secretPath` and expects its decision to answer `status`. */
export const decidedBy = (page: Page, secretPath: string, button: Locator) => (status: number) =>
  Promise.all([
    page.waitForResponse(
      (r) =>
        r.request().method() === "POST" && new URL(r.url()).pathname === `${secretPath}/decide`,
    ),
    button.click(),
  ]).then(([answer]) => expect(answer.status()).toBe(status));
