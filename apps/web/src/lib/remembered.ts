import type { Session } from "@/lib/session";

// The shell's layout, as the reader last left it, kept in this browser for them alone: whether
// the sidebar is folded, which Project groups are open, and the last Project shown. Ids and flags,
// never a record's contents (DECISIONS.md, offline reads). Each read and write is a convenience:
// storage that is blocked, full, or cleared reads as nothing kept.

type Remembered = {
  /** The sidebar is folded. */
  folded: boolean;
  /** Each Project group the reader opened (true) or folded (false), by Project id. */
  groups: Record<string, boolean>;
  /** The id of the Project last shown. */
  project: string;
};

const PREFIX = "ofrecord.shell.";
const keyOf = (session: Session, name: keyof Remembered) =>
  `${PREFIX}${name}:${session.organization.id}:${session.actor.id}`;

/** Forgets every reader's layout in this browser, as signing out forgets the editors' drafts. */
export function forgetShell() {
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  } catch {}
}

/** What is kept for the reader under `name`, or undefined. */
export function recall<N extends keyof Remembered>(
  session: Session,
  name: N,
): Remembered[N] | undefined {
  try {
    const raw = localStorage.getItem(keyOf(session, name));
    return raw === null ? undefined : (JSON.parse(raw) as Remembered[N]);
  } catch {
    return undefined;
  }
}

/** Keeps `value` for the reader under `name`. */
export function remember<N extends keyof Remembered>(
  session: Session,
  name: N,
  value: Remembered[N],
) {
  try {
    localStorage.setItem(keyOf(session, name), JSON.stringify(value));
  } catch {}
}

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
