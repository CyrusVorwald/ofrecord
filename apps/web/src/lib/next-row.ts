/**
 * The row to go to once the rows `ids` leave: the next in the order shown, else the one before;
 * none when no other is left. The Inbox goes on to it, and a list a removal shortens hands it focus
 * (docs/client-architecture.md, Layers). Its own module, so a settings list need not import the
 * Inbox's.
 */
export function nextRow<T extends { id: string }>(shown: T[], ids: ReadonlySet<string>) {
  const at = shown.findIndex((row) => ids.has(row.id));
  if (at === -1) return undefined;
  const left = (row: T) => !ids.has(row.id);
  return shown.slice(at + 1).find(left) ?? shown.slice(0, at).findLast(left);
}
