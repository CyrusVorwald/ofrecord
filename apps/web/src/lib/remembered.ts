import { THEME_KEY } from "./theme";

// What this browser keeps for the reader, in one place (sweep web A-1): the shell's layout, the
// assistant pane's width and whether it is open, New case's last process, and the turn a tab is
// following. Ids, flags, a width, and the followed turn's question, the reader's own words; never
// a record's contents (DECISIONS.md, offline reads). Every key names the Organization and the
// person, so the next person on a shared computer never meets another's, and signing out sweeps
// them all, as each session that loads sweeps every key of anyone else. The theme is the one key
// kept apart (theme.ts): the head script reads it before any script of the app runs, so it cannot
// name a person. Each read and write is a convenience: storage that is blocked, full, or cleared
// reads as nothing kept.

const ROOT = "ofrecord.";

/**
 * Whom a key is kept for: the Organization and the Actor a session names. Typed by its shape, so
 * this file needs nothing of session.ts, which sweeps through it as the session loads.
 */
export interface Reader {
  organization: { id: string };
  actor: { id: string };
}

/** Keys kept for the device rather than a person, which a session that loads never sweeps. */
const DEVICE_KEYS: readonly string[] = [THEME_KEY];

/** The key `name` is kept under for `reader`: `ofrecord.<name>:<org>:<actor>[:<scope>]`. */
const keyOf = (reader: Reader, name: string, scope: string | undefined) =>
  `${ROOT}${name}:${reader.organization.id}:${reader.actor.id}${scope === undefined ? "" : `:${scope}`}`;

/**
 * Whom a kept key names, read back by the segments `keyOf` writes: the second and third, since a
 * scope after them may hold colons of its own. Undefined for a key of no known shape.
 */
export function readerOf(key: string): { organization: string; actor: string } | undefined {
  if (!key.startsWith(ROOT)) return undefined;
  const [name, organization, actor] = key.slice(ROOT.length).split(":");
  return name && organization && actor ? { organization, actor } : undefined;
}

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
  session: Reader | undefined,
  name: string,
  { tab = false, scope }: { tab?: boolean; scope?: string } = {},
): Kept<T> {
  const key = session ? keyOf(session, name, scope) : "";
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

/** Removes, in both storages, every key of OfRecord's that `forgets` names. */
function sweep(forgets: (key: string) => boolean) {
  for (const tab of [false, true]) {
    try {
      const store = storage(tab);
      if (!store) continue;
      for (const key of Object.keys(store))
        if (key.startsWith(ROOT) && forgets(key)) store.removeItem(key);
    } catch {}
  }
}

/** What a part of the app keeps in this tab's memory alone, forgotten with the browser's storage. */
const inMemory = new Set<() => void>();

/**
 * Has `forget` run as the person signs out: a page the browser restores on Back keeps what its
 * modules held, so what they hold of the reader is forgotten with the storages.
 */
export const forgetOnSignOut = (forget: () => void) => {
  inMemory.add(forget);
};

/**
 * Forgets everything OfRecord keeps in this browser, in both storages and in this tab's memory, as
 * the person signs out: every reader's keys and the theme, so the next person here starts from
 * nothing of theirs.
 */
export const forgetBrowser = () => {
  sweep(() => true);
  for (const forget of inMemory) forget();
};

/**
 * Forgets, in both storages, every key kept for anyone but `reader`, as their session loads: other
 * people's, the reader's own under another Organization, and any key of no known shape. A session
 * that expired on a shared computer so leaves the next person nothing but the device's theme.
 */
export const forgetOthers = (reader: Reader) =>
  sweep((key) => {
    if (DEVICE_KEYS.includes(key)) return false;
    const named = readerOf(key);
    return named?.organization !== reader.organization.id || named.actor !== reader.actor.id;
  });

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
export const recall = <N extends keyof Remembered>(session: Reader, name: N) =>
  remembered<Remembered[N]>(session, `shell.${name}`).get();

/** Keeps `value` for the reader under `name`. */
export const remember = <N extends keyof Remembered>(
  session: Reader,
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
  session: Reader,
  all: readonly P[],
  open: readonly P[],
  slug: string | undefined,
): P[] {
  const shown = shownProject(all, open, slug, recall(session, "project"));
  const groups = recall(session, "groups") ?? {};
  return open.filter((p) => groups[p.id] ?? p.id === shown?.id);
}
