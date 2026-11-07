import { useQuery } from "@tanstack/react-query";
import { type Session, sessionOptions } from "@/lib/session";

// What this browser keeps for the reader, in one place (sweep web A-1): the shell's layout, the
// assistant pane's width and whether it is open, New case's last process, and the turn a tab is
// following. Ids, flags, a width, and the followed turn's question, the reader's own words; never
// a record's contents (DECISIONS.md, offline reads). Every key names the Organization and the
// person, so the next person on a shared computer never meets another's, and signing out sweeps
// them all. The theme is the one key kept apart (theme.ts): the head script reads it before any
// script of the app runs, so it cannot name a person. Each read and write is a convenience:
// storage that is blocked, full, or cleared reads as nothing kept.

const ROOT = "ofrecord.";

/** One value kept for the reader: read, written, and forgotten under its own key. */
export interface Kept<T> {
  /** The key it is kept under, or "" with no reader to keep it for. */
  key: string;
  get(): T | undefined;
  set(value: T): void;
  remove(): void;
}

/** The storage asked for, or none when the browser blocks it. */
function storage(tab: boolean): Storage | undefined {
  try {
    return tab ? window.sessionStorage : window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * The value kept for the reader under `name` (and `scope`, when one is named): in this browser,
 * or in this tab alone with `tab`. Without a session nothing is kept: no key without an owner.
 */
export function remembered<T>(
  session: Pick<Session, "organization" | "actor"> | undefined,
  name: string,
  { tab = false, scope }: { tab?: boolean; scope?: string } = {},
): Kept<T> {
  const key = session
    ? `${ROOT}${name}:${session.organization.id}:${session.actor.id}${scope === undefined ? "" : `:${scope}`}`
    : "";
  const at = (use: (store: Storage) => void) => {
    if (!key) return;
    try {
      const store = storage(tab);
      if (store) use(store);
    } catch {}
  };
  return {
    key,
    get() {
      let value: T | undefined;
      at((store) => {
        const raw = store.getItem(key);
        value = raw === null ? undefined : (JSON.parse(raw) as T);
      });
      return value;
    },
    set: (value) => at((store) => store.setItem(key, JSON.stringify(value))),
    remove: () => at((store) => store.removeItem(key)),
  };
}

/**
 * The session the shell has read, without suspending and never a read of its own: for a hook
 * that keeps something for the reader and draws before, or outside, the signed-in shell.
 */
export const useKnownSession = () => useQuery({ ...sessionOptions, enabled: false }).data;

/**
 * Forgets everything OfRecord keeps in this browser, in both storages, as the person signs out:
 * every reader's keys and the theme, so the next person here starts from nothing of theirs.
 */
export function forgetBrowser() {
  for (const tab of [false, true]) {
    try {
      const store = storage(tab);
      if (!store) continue;
      for (const key of Object.keys(store)) if (key.startsWith(ROOT)) store.removeItem(key);
    } catch {}
  }
}

/** The shell's layout, as the reader last left it. */
type Remembered = {
  /** The sidebar is folded. */
  folded: boolean;
  /** Each Project group the reader opened (true) or folded (false), by Project id. */
  groups: Record<string, boolean>;
  /** The id of the Project last shown. */
  project: string;
};

/** What is kept for the reader under `name`, or undefined. */
export const recall = <N extends keyof Remembered>(session: Session, name: N) =>
  remembered<Remembered[N]>(session, `shell.${name}`).get();

/** Keeps `value` for the reader under `name`. */
export const remember = <N extends keyof Remembered>(
  session: Session,
  name: N,
  value: Remembered[N],
) => remembered<Remembered[N]>(session, `shell.${name}`).set(value);

/**
 * The Project the shell shows: the page's, else the one last shown while it is still open, as
 * Linear starts New issue in the last team; else the first open one.
 */
export function shownProject<P extends { id: string; slug: string }>(
  all: readonly P[],
  open: readonly P[],
  slug: string | undefined,
  lastId: string | undefined,
): P | undefined {
  return all.find((p) => p.slug === slug) ?? open.find((p) => p.id === lastId) ?? open[0];
}

/**
 * The Projects whose sidebar groups show open: each as the reader left it, else open while it is
 * the Project shown. The shell reads their places before it draws, so its rows never arrive late.
 */
export function openGroups<P extends { id: string; slug: string }>(
  session: Session,
  all: readonly P[],
  open: readonly P[],
  slug: string | undefined,
): P[] {
  const shown = shownProject(all, open, slug, recall(session, "project"));
  const groups = recall(session, "groups") ?? {};
  return open.filter((p) => groups[p.id] ?? p.id === shown?.id);
}
