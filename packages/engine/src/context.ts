import {
  type ContextKind,
  type ContextLinkMode,
  type ContextSource,
  contextSourceWords,
} from "@ofrecord/schemas/context";
import { groupDigits } from "@ofrecord/schemas/number-format";
import { DAY_MS } from "./dates.ts";
import { caseLabel } from "./notices.ts";
import { capitalize, count, joinNames } from "./text.ts";

/**
 * The context item's rules (ADR 0014, section 7; docs/data-model.md, Context), pure: the key an
 * item is one by, what a candidate from a connector must hold, its excerpt, and what a new link
 * does to the one a Case already has. The service's one writer (`recordContext`) applies them.
 */

/** What a connector hands over, as the writer reads it (the port's `ContextCandidate`). */
export interface ContextCandidateShape {
  kind: string;
  externalId: string;
  url: string | null;
  title: string;
  text: string | null;
  author: { name: string; address: string | null };
  occurredAt: Date;
}

export const CONTEXT_LIMITS = {
  externalId: 500,
  url: 2000,
  title: 300,
  text: 100_000,
  name: 200,
  address: 320,
  excerpt: 280,
} as const;

/**
 * The key an item is one by within a Project: its app and the app's own id, trimmed, case kept
 * (Graph and Slack ids are case-sensitive), as Linear keeps one attachment per URL on an issue.
 */
export const contextKey = (source: string, externalId: string) => `${source}:${externalId.trim()}`;

export interface ContextProblem {
  path: string;
  message: string;
}

const httpsUrl = (url: string) => {
  try {
    return new URL(url).protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * A link back an app gave, as OfRecord answers it to a browser: an https address, else none, so a
 * `javascript:` or `data:` link never reaches an `href` (static review N-href).
 */
export const linkBack = (url: string | null | undefined): string | null =>
  url && url.length <= CONTEXT_LIMITS.url && httpsUrl(url) ? url : null;

const within = (value: string, max: number) => value.trim().length > 0 && value.length <= max;

/** What is wrong with a candidate, as a connector gave it, for the kinds its app gives. */
export function candidateProblems(
  c: ContextCandidateShape,
  kinds: readonly ContextKind[],
): ContextProblem[] {
  const found: ContextProblem[] = [];
  const add = (path: string, message: string) => found.push({ path, message });
  const L = CONTEXT_LIMITS;
  if (!(kinds as readonly string[]).includes(c.kind)) add("kind", "That app gives no such kind.");
  if (!within(c.externalId, L.externalId)) add("externalId", "An item needs its app's own id.");
  if (c.url !== null && linkBack(c.url) === null)
    add("url", "A link back must be an https address.");
  if (!within(c.title, L.title)) add("title", `A title is 1 to ${L.title} characters.`);
  if (c.text !== null && c.text.length > L.text)
    add("text", `The text is at most ${L.text} characters.`);
  if (!within(c.author.name, L.name)) add("author.name", "An item needs its author's name.");
  if (c.author.address !== null && c.author.address.length > L.address)
    add("author.address", "That address is too long.");
  if (Number.isNaN(c.occurredAt.getTime()))
    add("occurredAt", "An item needs the time it happened.");
  return found;
}

/** The first words of a text, on one line, cut at a word: what a row shows under its title. */
export function excerptOf(
  text: string | null,
  max: number = CONTEXT_LIMITS.excerpt,
): string | null {
  if (text === null) return null;
  const line = text.replace(/\s+/g, " ").trim();
  if (line === "") return null;
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * Of candidates sharing a key, the one that happened last; the others are the same item seen
 * earlier. Order of first sight is kept.
 */
export function mergeCandidates<T extends ContextCandidateShape>(
  source: string,
  list: readonly T[],
): T[] {
  const byKey = new Map<string, T>();
  for (const c of list) {
    const key = contextKey(source, c.externalId);
    const seen = byKey.get(key);
    if (!seen || c.occurredAt.getTime() > seen.occurredAt.getTime()) byKey.set(key, c);
  }
  return [...byKey.values()];
}

/** How strong a link is: a person's over a rule's over a suggestion. */
const rank: Record<ContextLinkMode, number> = { suggestion: 0, rule: 1, person: 2 };

export interface ExistingLink {
  by: ContextLinkMode;
  unlinked: boolean;
}

/**
 * What linking an item to a Case again does to the link it has:
 * - `insert`: there was none;
 * - `already`: a person links what is linked, which they are told;
 * - `raise`: a stronger mode takes a live link's place (a person confirms a suggestion);
 * - `revive`: a person links again what was unlinked or dismissed;
 * - `keep`: nothing changes. A rule or a suggestion never undoes a person's unlink or a dismissal,
 *   and never lowers a link, as Linear never suggests again what was dismissed.
 */
export type LinkStep = "insert" | "already" | "raise" | "revive" | "keep";

export function linkStep(existing: ExistingLink | undefined, by: ContextLinkMode): LinkStep {
  if (!existing) return "insert";
  if (existing.unlinked) return by === "person" ? "revive" : "keep";
  if (rank[by] > rank[existing.by]) return "raise";
  return by === "person" ? "already" : "keep";
}

/**
 * The Case mailbox (ADR 0014, section 7): mail forwarded or copied to
 * `<local>+<project>-<number>-<token>@<domain>` lands on that Case, Exchange's plus addressing
 * delivering it to the shared mailbox itself. The token is the Case's own, random, so an address
 * cannot be guessed from a case number (static review SB-4), as GitHub's reply-by-email address
 * carries a token. The address a Case shows, from the mailbox's and the Case's.
 */
export function caseMailboxAddress(
  mailbox: string,
  projectSlug: string,
  number: number,
  token: string,
): string {
  const [local, domain] = mailbox.split("@");
  return `${local}+${projectSlug}-${number}-${token}@${domain}`;
}

/**
 * The plus part of an address at a Case's mailbox: the Project's slug, the Case's number, and its
 * token, 16 lowercase hexadecimal characters (64 random bits).
 */
const PLUS_PART = /^([a-z0-9][a-z0-9-]*)-([1-9]\d{0,8})-([0-9a-f]{16})$/;

/**
 * The Cases an item's addresses name at the mailbox, each once, by Project slug, number, and
 * token; an address of another mailbox, the mailbox's own with no plus part, or one with no token
 * names none.
 */
export function casesAddressed(
  mailbox: string,
  addresses: readonly string[],
): { projectSlug: string; number: number; token: string }[] {
  const [local = "", domain = ""] = mailbox.toLowerCase().split("@");
  const found = new Map<string, { projectSlug: string; number: number; token: string }>();
  for (const address of addresses) {
    const [user = "", at = ""] = address.trim().toLowerCase().split("@");
    if (at !== domain || !user.startsWith(`${local}+`)) continue;
    const named = PLUS_PART.exec(user.slice(local.length + 1));
    if (!named?.[1] || !named[2] || !named[3]) continue;
    found.set(`${named[1]}-${named[2]}`, {
      projectSlug: named[1],
      number: Number(named[2]),
      token: named[3],
    });
  }
  return [...found.values()];
}

/** What a search covered, as `searchCoverage` words it. */
export interface SearchCoverageParts {
  /** Who it searched as. */
  as: string;
  /** Apps searched, in `contextSources` words, OfRecord's own content as `ofrecord`. */
  searched: readonly string[];
  notConnected: readonly string[];
  notAllowed: readonly string[];
  failed: readonly string[];
}

const appWords = (s: string) =>
  s === "ofrecord" ? "OfRecord" : (contextSourceWords[s as ContextSource] ?? s);
const named = (apps: readonly string[]) => joinNames([...new Set(apps)].map(appWords));

/**
 * The coverage note a search answers with: what it searched as whom, and each app it did not,
 * and why. "Searched OfRecord, Outlook, and Microsoft Teams as Rowan Reviewer; SharePoint not
 * allowed; Slack not connected."
 */
export function searchCoverage(c: SearchCoverageParts): string {
  const parts = [
    c.searched.length ? `Searched ${named(c.searched)} as ${c.as}` : `Searched nothing as ${c.as}`,
    ...(c.notAllowed.length ? [`${named(c.notAllowed)} not allowed`] : []),
    ...(c.failed.length ? [`${named(c.failed)} did not answer`] : []),
    ...(c.notConnected.length ? [`${named(c.notConnected)} not connected`] : []),
  ];
  return `${parts.join("; ")}.`;
}

/**
 * The one sentence every surface says when the assistant read text written outside the
 * Organization (ADR 0013, section 8): an answer in Ask, the brief, and the minutes alike.
 */
const OUTSIDE_TEXT_READ =
  "It read text written outside your organization, so what it proposes waits for you.";

/** That sentence, when a turn or a brief read outside text; else null. */
export const outsideTextSentence = (read: boolean): string | null =>
  read ? OUTSIDE_TEXT_READ : null;

/** What a lead is ranked by: its title, the words around the match, and when it was written. */
export interface RankedLead {
  title: string;
  excerpt: string | null;
  occurredAt: Date;
}

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/**
 * Leads from every app in one order, best first, as Microsoft Search and Glean rank across their
 * sources rather than app by app: each scored by the share of the search's words in its title
 * (counted twice) and in its excerpt, then by how recent it is, a year's age costing as much as
 * one word missing; ties keep the order the apps answered. Pure.
 */
export function rankLeads<T extends RankedLead>(leads: readonly T[], q: string, now: Date): T[] {
  const terms = [...new Set(wordsOf(q))];
  const share = (text: string | null) => {
    if (!text || terms.length === 0) return 0;
    const have = new Set(wordsOf(text));
    return terms.filter((t) => have.has(t)).length / terms.length;
  };
  const yearMs = 365 * DAY_MS;
  const score = (lead: T) =>
    2 * share(lead.title) +
    share(lead.excerpt) -
    Math.min(1, Math.max(0, now.getTime() - lead.occurredAt.getTime()) / yearMs) /
      Math.max(1, terms.length);
  return leads
    .map((lead, i) => ({ lead, i, s: score(lead) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.lead);
}

/** Each kind of item the assistant's coverage note counts, with its plural. */
const readPlurals = {
  "history entry": "history entries",
  "evidence item": "evidence items",
  comment: "comments",
  decision: "decisions",
  "context item": "context items",
  "transcript line": "transcript lines",
} as const;
export type ReadKind = keyof typeof readPlurals;

/** What one assistant turn read, counted as its coverage note names it (ADR 0013, section 2). */
export interface Ledger {
  /** The Cases read whole, with the version each was read at. */
  cases: { caseId: string; number: number; version: number }[];
  /** Per kind of item, how many were read. */
  counts: Map<ReadKind, number>;
  /** What a turn on a Case reads and this one did not: "comments", "connected items". */
  notRead: string[];
  /** For a Party's Cases: the Party's name, how many Cases, and the years they started in. */
  party: { name: string; cases: number; from: number | null; to: number | null } | null;
  /** How many of the conversation's first turns the model was not sent again. */
  leftOut: number;
}

export const emptyLedger = (): Ledger => ({
  cases: [],
  counts: new Map(),
  notRead: [],
  party: null,
  leftOut: 0,
});

/** Counts `n` more items of a kind the turn read. */
export const tally = (ledger: Ledger, kind: ReadKind, n: number): void => {
  ledger.counts.set(kind, (ledger.counts.get(kind) ?? 0) + n);
};

const counted = (n: number, kind: ReadKind) => count(n, kind, readPlurals[kind]);

/** The years a Party's Cases started in, as the note says them: "2023 to 2026", or "2026". */
const years = (from: number | null, to: number | null) =>
  from === null || to === null ? "" : from === to ? `, ${from}` : `, ${from} to ${to}`;

/**
 * The coverage note (DECISIONS.md, ADR 0013: "Based on Case 35 at version 12: 14 history entries
 * and 6 evidence items. Comments not read."), written from what the turn's work log read and never
 * by the model, as Granola ends an answer with what it searched.
 */
export function coverageSentence(ledger: Ledger): string {
  return `${readSummary(ledger)}${
    ledger.leftOut > 0
      ? ` It did not reread the first ${count(ledger.leftOut, "turn")} of this conversation.`
      : ""
  }`;
}

/** What the coverage note says the turn read, before what it left out of the conversation. */
function readSummary(ledger: Ledger): string {
  const items = [...ledger.counts.entries()]
    .filter(([, n]) => n > 0)
    .map(([k, n]) => counted(n, k));
  const notRead = ledger.notRead.length
    ? ` ${capitalize(joinNames(ledger.notRead))} not read.`
    : "";
  if (ledger.party) {
    const { name, cases, from, to } = ledger.party;
    const read = items.length ? ` Within them: ${joinNames(items)}.` : "";
    return `Read ${count(cases, "case")} for ${name}${years(from, to)}.${read} Cases you cannot read are not counted.`;
  }
  const at = joinNames(ledger.cases.map((c) => `${caseLabel(c.number)} at version ${c.version}`));
  if (!at) return items.length ? `Read ${joinNames(items)}.${notRead}` : `Read nothing.${notRead}`;
  return `Based on ${at}${items.length ? `: ${joinNames(items)}` : ""}.${notRead}`;
}

/** One read of an assistant turn, as its work log says it. */
export type ReadStep =
  | { kind: "case"; caseNumber: number }
  | { kind: "history" | "comments" | "connected"; caseNumber: number; n: number }
  | { kind: "transcript"; meeting: string; n: number }
  | { kind: "listed"; n: number; party?: string }
  | { kind: "searched"; q: string; leads: number; found: number };

/** A read's line in the work log: "Read 1 comment on Case 12". */
export function readSentence(step: ReadStep): string {
  switch (step.kind) {
    case "case":
      return `Read ${caseLabel(step.caseNumber)}`;
    case "history":
      return `Read ${counted(step.n, "history entry")} of ${caseLabel(step.caseNumber)}`;
    case "comments":
      return `Read ${counted(step.n, "comment")} on ${caseLabel(step.caseNumber)}`;
    case "connected":
      return `Read ${count(step.n, "item")} connected to ${caseLabel(step.caseNumber)}`;
    case "transcript":
      return `Read ${count(step.n, "line")} of the transcript of ${step.meeting}`;
    case "listed":
      return `Listed ${count(step.n, "case")}${step.party ? ` for ${step.party}` : ""}`;
    case "searched":
      return `Searched for ${step.q}: ${count(step.leads, "lead")}, ${groupDigits(String(step.found))} in OfRecord`;
  }
}
