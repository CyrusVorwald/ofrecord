import type { ContextKind, ContextLinkMode } from "@ofrecord/schemas/context";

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
  if (c.url !== null && (c.url.length > L.url || !httpsUrl(c.url)))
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
