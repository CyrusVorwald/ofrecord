/**
 * Which notice an inbox row shows (ADR 0012), as Linear's inbox picks a stack's main notification:
 * an unread notice before a read one; then one that resists dismissal, a Return, an overdue
 * deadline, or one due soon, since it asks the reader to act and is not read by opening the case; then a mention
 * from the last 72 hours, which asks the reader something, before a reply from them, which may only
 * answer (wave 7, daily walkthrough D-6: a newer reply hid the question asked); then the newest.
 * The rest follow newest first.
 */

/** How long a mention or a reply leads its group, as Linear's `PRIORITIZE_MENTION_NOTIFICATION_IN_LAST_HOURS`. */
const MENTION_LEADS_MS = 72 * 3_600_000;

/** The kinds that lead whatever their age: they ask the reader to act. */
export const urgent = ["returned", "overdue", "due_soon"];

export interface Ranked {
  kind: string;
  created_at: Date;
  unread: boolean;
}

/** How a notice ranks within its group, lower first. */
const tierOf = (n: Ranked, now: Date): number => {
  if (urgent.includes(n.kind)) return 0;
  const recent = now.getTime() - n.created_at.getTime() <= MENTION_LEADS_MS;
  if (recent && n.kind === "mentioned") return 1;
  if (recent && n.kind === "replied") return 2;
  return 3;
};

/** The group's notices in the order its row shows them: the main notice first. */
export function mainFirst<T extends Ranked>(notices: readonly T[], now: Date): T[] {
  const newest = [...notices].sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  const [main] = [...newest].sort(
    (a, b) => Number(b.unread) - Number(a.unread) || tierOf(a, now) - tierOf(b, now),
  );
  return main ? [main, ...newest.filter((n) => n !== main)] : [];
}
