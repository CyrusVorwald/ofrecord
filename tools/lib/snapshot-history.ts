/**
 * The note an API version's snapshot carries (`info.x-ofrecord-snapshot`, tools/api-compat.ts):
 * the latest rewrite's reason, day and absorbed breaks, and `history`, every rewrite since the
 * history was kept, oldest first, each with the commit on main it was made from. A rewrite appends
 * to the history, so from then on a later rewrite never loses why an earlier one absorbed a break;
 * earlier rewrites are in git's history of the file.
 */
export interface SnapshotWrite {
  reason: string;
  date: string;
  allowed_breaking?: { reason: string | undefined; changes: string[] };
  /**
   * The commit on main the rewrite was made from, the merge base of `HEAD` and `origin/main` when
   * `--update` ran, which main's rebase merges never rewrite. The entries seeded from git when the
   * history began name instead the commit on main that carried each, as the base each was made
   * from was not recorded; they say `seeded: true`.
   */
  commit: string;
  seeded?: true;
}
export interface SnapshotNote extends Omit<SnapshotWrite, "commit" | "seeded"> {
  history: SnapshotWrite[];
}

/** The note after one more rewrite: the rewrite on top, and appended to the earlier history. */
export function rewritten(previous: unknown, write: SnapshotWrite): SnapshotNote {
  const history = Array.isArray((previous as { history?: unknown } | undefined)?.history)
    ? ((previous as { history: SnapshotWrite[] }).history ?? [])
    : [];
  const { commit: _commit, seeded: _seeded, ...latest } = write;
  return { ...latest, history: [...history, write] };
}
