/**
 * The coverage note (DECISIONS.md, ADR 0013: "Based on Case 35 at version 12: 14 history entries
 * and 6 evidence items. Comments not read."), written from what the turn's work log read and never
 * by the model, as Granola ends an answer with what it searched. Pure.
 */

/** What a turn read, counted as the note names it. */
export interface Ledger {
  /** The Cases read whole, with the version each was read at. */
  cases: { caseId: string; number: number; version: number }[];
  /** Per kind of item, how many were read: `history entry`, `evidence item`, `comment`, `decision`. */
  counts: Map<string, number>;
  /** Kinds a turn on a Case reads and this one did not. */
  notRead: string[];
  /** For a Party's Cases: the Party's name, how many Cases, and the years they started in. */
  party: { name: string; cases: number; from: number | null; to: number | null } | null;
}

export const emptyLedger = (): Ledger => ({
  cases: [],
  counts: new Map(),
  notRead: [],
  party: null,
});

export const count = (ledger: Ledger, kind: string, n: number) =>
  ledger.counts.set(kind, (ledger.counts.get(kind) ?? 0) + n);

/** "14 history entries", "1 evidence item". */
const counted = (n: number, kind: string) => {
  const plural = kind.endsWith("y") ? `${kind.slice(0, -1)}ies` : `${kind}s`;
  return `${n} ${n === 1 ? kind : plural}`;
};

/** "a", "a and b", "a, b, and c". */
function joined(parts: string[]): string {
  if (parts.length < 2) return parts[0] ?? "";
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The years a Party's Cases started in, as the note says them: "2023 to 2026", or "2026". */
const years = (from: number | null, to: number | null) =>
  from === null || to === null ? "" : from === to ? `, ${from}` : `, ${from} to ${to}`;

export function coverageSentence(ledger: Ledger): string {
  const items = [...ledger.counts.entries()]
    .filter(([, n]) => n > 0)
    .map(([k, n]) => counted(n, k));
  const notRead = ledger.notRead.length ? ` ${capital(joined(ledger.notRead))} not read.` : "";
  if (ledger.party) {
    const { name, cases, from, to } = ledger.party;
    const read = items.length ? ` Within them: ${joined(items)}.` : "";
    return `Read ${counted(cases, "case")} for ${name}${years(from, to)}.${read} Cases you cannot read are not counted.`;
  }
  const at = joined(ledger.cases.map((c) => `Case ${c.number} at version ${c.version}`));
  if (!at) return items.length ? `Read ${joined(items)}.${notRead}` : `Read nothing.${notRead}`;
  return `Based on ${at}${items.length ? `: ${joined(items)}` : ""}.${notRead}`;
}
