/**
 * Which notice an inbox row shows (ADR 0016), as Linear's inbox picks a stack's main notification:
 * an unread notice before a read one; then one that resists dismissal, a Return, an overdue
 * deadline, or one due soon, since it asks the reader to act and is not read by opening the case; then a mention or
 * a reply from the last 72 hours; then the newest. The rest follow newest first.
 */

/** How long a mention or a reply leads its group, as Linear's `PRIORITIZE_MENTION_NOTIFICATION_IN_LAST_HOURS`. */
const MENTION_LEADS_MS = 72 * 3_600_000;

/** The kinds that lead whatever their age: they ask the reader to act. */
export const urgent = ["returned", "overdue", "due_soon"];
const addressed = new Set(["mentioned", "replied"]);

export interface Ranked {
  kind: string;
  created_at: Date;
  unread: boolean;
}

/** How a notice ranks within its group, lower first. */
const tierOf = (n: Ranked, now: Date): number => {
  if (urgent.includes(n.kind)) return 0;
  if (addressed.has(n.kind) && now.getTime() - n.created_at.getTime() <= MENTION_LEADS_MS) return 1;
  return 2;
};

/** The group's notices in the order its row shows them: the main notice first. */
export function mainFirst<T extends Ranked>(notices: readonly T[], now: Date): T[] {
  const newest = [...notices].sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  const [main] = [...newest].sort(
    (a, b) => Number(b.unread) - Number(a.unread) || tierOf(a, now) - tierOf(b, now),
  );
  return main ? [main, ...newest.filter((n) => n !== main)] : [];
}
