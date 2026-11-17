/**
 * The row to go to once the rows `gone` leave: of the rows in `before`, the order shown while they
 * were there, the first after the first gone row that is still in `now` and not gone, else the
 * nearest before it, given as `now` holds it; none when no other row is left. A gone row `before`
 * does not hold falls to the first row of `now` not gone. The Inbox and My work go on to it, and a
 * list a removal shortens hands it focus (docs/client-architecture.md, Layers). Its own module, so
 * a settings list need not import the Inbox's.
 */
export function nextRow<T extends { id: string }>(
  before: T[],
  gone: ReadonlySet<string>,
  now: T[] = before,
): T | undefined {
  const present = new Map(now.filter((row) => !gone.has(row.id)).map((row) => [row.id, row]));
  const at = before.findIndex((row) => gone.has(row.id));
  if (at === -1) return present.values().next().value;
  const here = (row: T) => present.has(row.id);
  const found = before.slice(at + 1).find(here) ?? before.slice(0, at).findLast(here);
  return found && present.get(found.id);
}
