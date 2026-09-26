import { formatDate } from "@ofrecord/engine";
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

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** "1 try", "3 tries". */
export const tries = (n: number): string => (n === 1 ? "1 try" : `${n} tries`);

/** The sentence saying why a job failure reached this person, without the error itself. */
export const failureSentence = (what: string, attempts: number): string =>
  `OfRecord could not ${what} after ${tries(attempts)}.`;

const attention = (n: string) =>
  n ? `Something needs your attention on ${n}` : "Something needs your attention";

/**
 * One subject per kind. A raised acknowledgement's name already says what failed, so its notices
 * all read "Something needs your attention on Case 12", as a failure notice with no Requirement does.
 */
function subjectOf(c: NoticeContent): string {
  const n = c.case ? `Case ${c.case.number}` : "";
  const onCase = c.case ? `${n}, ${c.case.processName}` : "";
  const name = c.requirement?.name ?? "A request";
  if (c.requirement?.raised && c.kind !== "resent") return attention(n);
  switch (c.kind) {
    case "assigned":
      return `${name} is waiting on you: ${onCase}`;
    case "reassigned":
      return `${name} was reassigned to you: ${onCase}`;
    case "returned":
      return `${n} was returned to you`;
    case "overdue":
      return `${name} on ${n} is overdue`;
    case "resent":
      return `A new link for ${name}: ${onCase}`;
    case "job_failed":
      return attention(n);
    default:
      return unreachable(c.kind);
  }
}

/** A new notice kind fails the build here until it has its words. */
function unreachable(kind: never): never {
  throw new Error(`No words for notices of kind ${String(kind)}.`);
}

/** The opening paragraphs, one sentence each. */
function lead(c: NoticeContent): string[] {
  const name = c.requirement?.name ?? "";
  const n = c.case ? `Case ${c.case.number}` : "";
  const out: string[] = [];
  // A raised acknowledgement's name says what failed; its description says what to do.
  if (c.requirement?.raised && c.kind !== "resent") out.push(`${name} (${n}).`);
  else
    switch (c.kind) {
      case "assigned":
        out.push(`${name} on ${n} is waiting on you.`);
        break;
      case "reassigned":
        out.push(`${name} on ${n} was reassigned to you.`);
        break;
      case "returned":
        if (c.returned) {
          out.push(
            `${c.returned.byName} returned ${n} to you from ${c.returned.fromName}${c.returned.rationale ? `: ${c.returned.rationale}` : "."}`,
          );
        }
        out.push(`${name} is open again.`);
        break;
      case "overdue":
        out.push(`${name} on ${n} is overdue.`);
        break;
      case "resent":
        out.push(`Here is a new link for ${name} on ${n}.`);
        break;
      case "job_failed":
        if (c.failure) {
          out.push(
            failureSentence(c.failure.what, c.failure.attempts),
            "An administrator can see the error in the audit log.",
          );
        }
        break;
      default:
        unreachable(c.kind);
    }
  if (c.requirement?.whyRequired && c.kind !== "job_failed") out.push(c.requirement.whyRequired);
  if (c.requirement?.dueAt && c.kind !== "job_failed") {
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
  const subject = subjectOf(c);
  const paragraphs = lead(c);
  const caseLines = c.case
    ? [
        `${c.case.processName}, Case ${c.case.number}${c.case.objectName && c.case.objectName !== c.case.processName ? ` (${c.case.objectName})` : ""}`,
        ...c.case.facts.map((f) => `${f.label}: ${f.value}`),
      ]
    : [];
  const linkLines = c.link
    ? [
        "Open this link to see the Case and record your decision:",
        c.link.url,
        linkLife(c.link.expiresAt),
      ]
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
    ? `<p style="margin:16px 0"><a href="${escapeHtml(c.link.url)}" style="display:inline-block;padding:10px 16px;background:#111;color:#fff;text-decoration:none;border-radius:4px">Open the Case</a></p>` +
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
