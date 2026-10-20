import pg from "pg";

/**
 * Every test run watches each database client for a second query sent while one is still running
 * (wave 6 fix, exploratory F2): a transaction's client runs one statement at a time, so a
 * `Promise.all` over it gains nothing, queues behind itself, leaves the rest queued on an aborted
 * transaction when one fails, and pg 9 refuses it. `takeOverlaps` answers what was seen since it
 * was last asked; the setup file fails the test that sent one.
 */
type Watched = { _activeQuery?: unknown; _queryQueue?: unknown[] };

let overlaps: Error[] = [];
const original = pg.Client.prototype.query;

export function watchOverlappingQueries(): void {
  if ((pg.Client.prototype.query as { watched?: boolean }).watched) return;
  const watched = function (this: Watched, ...args: unknown[]) {
    if (this._activeQuery || (this._queryQueue?.length ?? 0) > 0)
      overlaps.push(new Error("A query was sent on a database client still running another."));
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof original & { watched?: boolean };
  watched.watched = true;
  pg.Client.prototype.query = watched;
}

export function takeOverlaps(): Error[] {
  const seen = overlaps;
  overlaps = [];
  return seen;
}
