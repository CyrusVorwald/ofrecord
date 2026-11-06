// Escape on a case goes back to the list it was opened from, as Linear's Escape on an issue does
// ("Back: Esc"), to the history entry the list was in, so the list's cursor is on the row again
// (docs/client-architecture.md, Keys, row menus, and the action registry). For the life of the tab:
// nothing is persisted.

import { entryMemory } from "./entry-memory";

/** A history entry as the router's history holds it: its address, its key, and its place. */
export interface Entry {
  pathname: string;
  state: { __TSR_key?: string | undefined; __TSR_index?: number | undefined };
}

/** My work, or a Project's case list: the lists a case is opened from. */
export const isList = (pathname: string) =>
  /^\/work\/?$/.test(pathname) || /^\/projects\/[^/]+\/cases\/?$/.test(pathname);

/** A case's page; a new case's form is not one. */
export const isCase = (pathname: string) =>
  /^\/projects\/[^/]+\/cases\/[^/]+\/?$/.test(pathname) && !/\/cases\/new\/?$/.test(pathname);

/**
 * The place in history of the list a case's entry `to` was opened from, arriving from `from`: the
 * list's own entry when `from` is a list behind it, else what the case's entry before it had, as
 * opening a requirement or a tab adds an entry of the same case. Arriving back, or from elsewhere,
 * there is none.
 */
export function listBehind(
  from: Entry | undefined,
  to: Entry,
  known: (key: string) => number | undefined,
): number | undefined {
  const at = to.state.__TSR_index;
  const was = from?.state.__TSR_index;
  if (!from || at === undefined || was === undefined || !isCase(to.pathname)) return undefined;
  if (isList(from.pathname)) return was < at ? was : undefined;
  const key = from.state.__TSR_key;
  return from.pathname === to.pathname && was <= at && key ? known(key) : undefined;
}

/** Each case entry's list, by the entry's key. */
const lists = entryMemory<number>();

/** Notes the list a case's entry was opened from, as the router arrives at it. */
export function noteArrival(from: Entry | undefined, to: Entry) {
  const key = to.state.__TSR_key;
  if (!key || lists.has(key)) return;
  const list = listBehind(from, to, (k) => lists.get(k));
  if (list !== undefined) lists.set(key, list);
}

/** How far back the list the case shown was opened from is, as `history.go` takes it; none, none. */
export function stepsToList(entry: Entry["state"]): number | undefined {
  const list = entry.__TSR_key ? lists.get(entry.__TSR_key) : undefined;
  const at = entry.__TSR_index;
  return list !== undefined && at !== undefined && list < at ? list - at : undefined;
}
