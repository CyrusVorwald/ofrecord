import { formatDate, stop } from "@ofrecord/engine";
import { escapeHtml } from "../text.ts";
import type { NoticeKind } from "./index.ts";

/**
 * The emailed notices (docs/product-principles.md, 3 and 5): the Case summary, what is asked and
 * by when, and one link to the page that records the decision. Plain text first, with a small HTML
 * copy of the same words; the service renders them without a template library.
 */
export interface NoticeContent {
  kind: NoticeKind;
  recipientName: string;
  organizationName: string;
  case?: {
    number: number;
    processName: string;
    objectName: string;
    facts: { label: string; value: string }[];
  };
  requirement?: {
    name: string;
    /** An acknowledgement OfRecord added because a job failed (raise.ts). */
    raised?: boolean;
    /** The engine's sentence saying why it applies, with its description. */
    whyRequired?: string;
    dueAt?: Date;
    overdue?: boolean;
  };
  link?: { url: string; expiresAt: Date };
  returned?: { byName: string; fromName: string; rationale?: string };
  /** A failed job with no Case to raise it on: what could not be done, as a verb phrase. */
  failure?: { what: string; attempts: number };
}

export interface RenderedNotice {
  subject: string;
  text: string;
  html: string;
}

/** "1 try", "3 tries". */
export const tries = (n: number): string => (n === 1 ? "1 try" : `${n} tries`);

/** Where the error of a failed job is read, since what a person reads never carries it. */
export const ERROR_IN_AUDIT_LOG = "An administrator can read the error in the audit log.";

/** The sentence saying why a job failure reached this person, without the error itself. */
export const failureSentence = (what: string, attempts: number): string =>
  `OfRecord could not ${what} after ${tries(attempts)}.`;

const attention = (n: string) =>
  n ? `Something needs your attention on ${n}` : "Something needs your attention";

/** "Case 12", or nothing for a notice with no Case. */
const caseNo = (c: NoticeContent) => (c.case ? `Case ${c.case.number}` : "");
/** "Case 12, Purchase request", or nothing. */
const onCase = (c: NoticeContent) => (c.case ? `${caseNo(c)}, ${c.case.processName}` : "");
/** The Requirement's name; a subject says "A requirement" when there is none, a lead nothing. */
const named = (c: NoticeContent, fallback = "") => c.requirement?.name ?? fallback;

/** A kind's words: one subject, and the opening paragraphs, one sentence each. */
interface NoticeWords {
  subject(c: NoticeContent): string;
  lead(c: NoticeContent): string[];
  /** Keeps these words for a raised acknowledgement too, where others say what failed. */
  ownWordsWhenRaised?: true;
  /** Leaves out the Requirement's reason and due date after the lead. */
  withoutRequirement?: true;
}

/** Every kind's words; the `Record` makes a new kind fail the build until it has them. */
const noticeWords: Record<NoticeKind, NoticeWords> = {
  assigned: {
    subject: (c) => `${named(c, "A requirement")} is waiting on you: ${onCase(c)}`,
    lead: (c) => [`${named(c)} on ${caseNo(c)} is waiting on you.`],
  },
  reassigned: {
    subject: (c) => `${named(c, "A requirement")} was reassigned to you: ${onCase(c)}`,
    lead: (c) => [`${named(c)} on ${caseNo(c)} was reassigned to you.`],
  },
  returned: {
    subject: (c) => `${caseNo(c)} was returned to you`,
    lead: (c) => [
      ...(c.returned
        ? [
            `${c.returned.byName} returned ${caseNo(c)} to you from ${c.returned.fromName}${c.returned.rationale ? `: ${stop(c.returned.rationale)}` : "."}`,
          ]
        : []),
      `${named(c)} is open again.`,
    ],
  },
  overdue: {
    subject: (c) => `${named(c, "A requirement")} on ${caseNo(c)} is overdue`,
    lead: (c) => [`${named(c)} on ${caseNo(c)} is overdue.`],
  },
  resent: {
    subject: (c) => `A new link for ${named(c, "A requirement")}: ${onCase(c)}`,
    lead: (c) => [`Here is a new link for ${named(c)} on ${caseNo(c)}.`],
    ownWordsWhenRaised: true,
  },
  job_failed: {
    subject: (c) => attention(caseNo(c)),
    lead: (c) =>
      c.failure ? [failureSentence(c.failure.what, c.failure.attempts), ERROR_IN_AUDIT_LOG] : [],
    withoutRequirement: true,
  },
};

/**
 * A raised acknowledgement's name already says what failed, and its description what to do, so
 * its notices read "Something needs your attention on Case 12", as a failure with no Requirement
 * does, and open with its name.
 */
const raisedWords: Pick<NoticeWords, "subject" | "lead"> = {
  subject: (c) => attention(caseNo(c)),
  lead: (c) => [`${named(c)} (${caseNo(c)}).`],
};

function wordsOf(c: NoticeContent): NoticeWords {
  const words = noticeWords[c.kind];
  return c.requirement?.raised && !words.ownWordsWhenRaised ? { ...words, ...raisedWords } : words;
}

/** The opening paragraphs, then why the Requirement applies and when it is due. */
function lead(c: NoticeContent, words: NoticeWords): string[] {
  const out = words.lead(c);
  if (words.withoutRequirement) return out;
  if (c.requirement?.whyRequired) out.push(c.requirement.whyRequired);
  if (c.requirement?.dueAt) {
    out.push(
      c.requirement.overdue
        ? `It was due on ${formatDate(c.requirement.dueAt)}.`
        : `It is due on ${formatDate(c.requirement.dueAt)}.`,
    );
  }
  return out;
}

/**
 * How long the link lasts. Dates come from the engine's `formatDate`, the one function the engine's
 * sentences, these notices, and the API's emailed page all use.
 */
const linkLife = (expiresAt: Date) =>
  `This link records one decision and stops working on ${formatDate(expiresAt)}.`;

export function renderNotice(c: NoticeContent): RenderedNotice {
  const words = wordsOf(c);
  const subject = words.subject(c);
  const paragraphs = lead(c, words);
  const caseLines = c.case
    ? [
        `${c.case.processName}, Case ${c.case.number}${c.case.objectName && c.case.objectName !== c.case.processName ? ` (${c.case.objectName})` : ""}`,
        ...c.case.facts.map((f) => `${f.label}: ${f.value}`),
      ]
    : [];
  const linkLines = c.link
    ? ["Open this link to see the case and decide:", c.link.url, linkLife(c.link.expiresAt)]
    : [];
  const footer = [c.organizationName, "Not you? Ignore this message."];
  const text = [
    `Hello ${c.recipientName},`,
    paragraphs.join("\n"),
    caseLines.join("\n"),
    linkLines.join("\n"),
    footer.join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");

  const p = (s: string) => `<p style="margin:0 0 12px">${escapeHtml(s)}</p>`;
  const facts = c.case
    ? `<p style="margin:0 0 4px"><strong>${escapeHtml(caseLines[0] ?? "")}</strong></p>` +
      (c.case.facts.length
        ? `<table style="border-collapse:collapse;margin:0 0 12px">${c.case.facts
            .map(
              (f) =>
                `<tr><td style="padding:2px 12px 2px 0;color:#555">${escapeHtml(f.label)}</td><td style="padding:2px 0">${escapeHtml(f.value)}</td></tr>`,
            )
            .join("")}</table>`
        : "")
    : "";
  const link = c.link
    ? `<p style="margin:16px 0"><a href="${escapeHtml(c.link.url)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:4px">Open the case</a></p>` +
      p(`Or copy this link: ${c.link.url}`) +
      p(linkLife(c.link.expiresAt))
    : "";
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.4;color:#111;max-width:560px">${p(
    `Hello ${c.recipientName},`,
  )}${paragraphs.map(p).join("")}${facts}${link}<p style="margin:24px 0 0;color:#555;font-size:13px">${escapeHtml(
    c.organizationName,
  )}<br>Not you? Ignore this message.</p></body></html>`;
  return { subject, text, html };
}
