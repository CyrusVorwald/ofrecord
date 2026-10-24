import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";

/**
 * Drops the test databases runs are done with, on connections to the maintenance database that
 * global setup (`setup.ts`) holds, a fixed number however many clones wait: K runs at once with N
 * closed clones each held K×N connections when each drop had its own. A `DROP DATABASE` forces a
 * checkpoint of the whole cluster, and drops waiting at the same moment share one, so the cost is
 * the number of batches, not of clones. During the run two connections drop this run's closed
 * clones (`database.ts`), a pair at a time or one that has waited ten seconds; at teardown, when
 * every file's pool has closed, all that is left goes at once on up to eight.
 *
 * The first connection holds the run's lock (`RUN_LOCK`, keyed by the template and the run's id)
 * and a shared lock on the template (`TEMPLATE_LOCK`) from before the run uses the template to the
 * run's end. Once per process a sweep, one process in the cluster at a time (`SWEEP_LOCK`), drops
 * what dead runs left: a closed clone of a run whose lock is free; the open clones of a run whose
 * lock it can take and to which no session is connected, as when a run is killed before its
 * teardown; and a template of older migrations, unused for a day (`USED_AT`), that no run holds,
 * has no clone left, and nothing is connected to. Only a template of this format
 * (`TEMPLATE_FORMAT`, hashed into its name and written as its mark) and its clones are swept that
 * far: a run on code from before these locks never shares a template with one on this code, so it
 * is never taken for a dead one; of its runs only closed clones go, which nothing opens again.
 * Advisory locks are local to a database, so every one is taken on the maintenance database.
 */
export interface Reaper {
  /**
   * The first connection, opened and the run's locks taken on first use; setup's admin work runs
   * on it.
   */
  client(): Promise<Client>;
  /** One pass: drops this run's closed clones, two at a time, however many there are. */
  tick(): Promise<void>;
  /** Drops what dead runs left, unless another process is sweeping; answers whether it swept. */
  sweep(): Promise<boolean>;
  /** Sweeps once, then each second drops this run's closed clones in pairs, until stopped. */
  start(): { stop(): Promise<void> };
  /** Drops every clone of the run left, a cut-off file's too, at once, and keeps the template. */
  dropRun(): Promise<void>;
  /** Ends the connections, which lets go of the run's locks. */
  end(): Promise<void>;
}

/** Two-key advisory lock classes of their own, beside the migrator's 20306 (`migrate.ts`). */
export const RUN_LOCK = 20307;
export const SWEEP_LOCK = "20308, 0";
export const TEMPLATE_LOCK = 20309;
/**
 * The template's format: hashed into its name and written as its mark once its migrations ran to
 * the end. A run of another format, which takes none of these locks, never uses this template.
 */
export const TEMPLATE_FORMAT = "ofrecord test template, format 2: run locks";
/**
 * The setting on a template that says when a run last began on it. Another worktree's branch has
 * migrations of its own, so a template no run holds now may be one a worktree uses next; one unused
 * for a day is taken for one of older migrations.
 */
export const USED_AT = "ofrecord.test_used_at";
const UNUSED_FOR = "1 day";

const CLONE = "^ofrecord_test_[0-9a-f]{8}_[0-9a-f]{16}$";
/** A clone's run: its template's name, an underscore, and the run's 8 hex characters. */
const runOf = (clone: string) => clone.slice(0, -8);
/** The most connections teardown drops on at once. */
const TEARDOWN_CONNECTIONS = 8;
/** How long a lone closed clone waits for a second to share its drop's checkpoint. */
const PAIR_WAIT_MS = 10_000;
const TEMPLATE = "^ofrecord_test_[0-9a-f]{8}$";

export function createReaper(maintenanceUrl: string, template: string, run: string): Reaper {
  let open: Promise<Client> | undefined;
  let spare: Promise<Client> | undefined;
  /** A connection to the maintenance database; `forget` runs if the server ends it. */
  const connect = async (forget: () => void) => {
    const c = new Client({ connectionString: maintenanceUrl });
    // A connection the server ends emits 'error'; without a listener that ends the process.
    c.on("error", (error) => {
      console.warn("the test database reaper lost a connection", error);
      forget();
    });
    await c.connect();
    return c;
  };
  const client = () => {
    open ??= connect(() => {
      open = undefined;
    })
      .then(async (c) => {
        await c.query(`SELECT pg_advisory_lock(${RUN_LOCK}, hashtext($1))`, [`${template}_${run}`]);
        await c.query(`SELECT pg_advisory_lock_shared(${TEMPLATE_LOCK}, hashtext($1))`, [template]);
        return c;
      })
      .catch((error: unknown) => {
        open = undefined;
        throw error;
      });
    return open;
  };
  /** The second connection, which only drops. */
  const second = () => {
    spare ??= connect(() => {
      spare = undefined;
    }).catch((error: unknown) => {
      spare = undefined;
      throw error;
    });
    return spare;
  };
  const names = async (query: string, values: unknown[] = []) =>
    (await (await client()).query<{ datname: string }>(query, values)).rows.map((r) => r.datname);
  /** Drops the names `queue` holds on `c`, one after another, until it is empty. */
  const lane = async (queue: string[], c: Client) => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const dropping = name;
      await c
        .query(`DROP DATABASE IF EXISTS ${dropping} WITH (FORCE)`)
        .catch((error: unknown) => console.warn("could not drop", dropping, error));
    }
  };
  /**
   * Drops `list` on up to `width` connections at once: the two the reaper holds, then ones opened
   * for this and ended after. A connection that cannot be opened, the cluster full, leaves its share
   * to the others.
   */
  const drop = async (list: string[], width = 2) => {
    const queue = [...list];
    const opened: Client[] = [];
    const extra = async () => {
      const c = await connect(() => {});
      opened.push(c);
      return c;
    };
    const count = Math.min(width, list.length);
    const lanes = [client()];
    if (count > 1) lanes.push(second());
    for (let i = 2; i < count; i++) lanes.push(extra());
    try {
      await Promise.all(
        lanes.map((on) =>
          on.then(
            (c) => lane(queue, c),
            () => undefined,
          ),
        ),
      );
      // Whatever a failed lane would have taken goes on the first connection.
      await lane(queue, await client());
    } finally {
      for (const c of opened) await c.end().catch(() => {});
    }
  };
  /**
   * The clones, by `CLONE`'s exact pattern, whose names start with `prefix`; closed ones only if
   * `closedOnly`.
   */
  const clonesOf = (prefix: string, closedOnly: boolean) =>
    names(
      `SELECT datname FROM pg_database WHERE starts_with(datname, $1) AND datname ~ $2${closedOnly ? " AND NOT datallowconn" : ""}`,
      [prefix, CLONE],
    );
  const own = `${template}_${run}`;
  const tick = async () => drop(await clonesOf(own, true));
  /** Runs `then` under the advisory lock `key` if no other session holds it, and unlocks. */
  const ifFree = async (c: Client, key: string, then: () => Promise<void>) => {
    const { rows } = await c.query<{ ok: boolean }>(`SELECT pg_try_advisory_lock(${key}) AS ok`);
    if (!rows[0]?.ok) return false;
    try {
      await then();
    } finally {
      await c.query(`SELECT pg_advisory_unlock(${key})`);
    }
    return true;
  };
  /** Whether any session is connected to a database whose name starts with `prefix`. */
  const busy = async (c: Client, prefix: string) =>
    (
      await c.query("SELECT 1 FROM pg_stat_activity WHERE starts_with(datname, $1) LIMIT 1", [
        prefix,
      ])
    ).rows.length > 0;
  const hashOf = async (c: Client, text: string) =>
    (await c.query<{ h: number }>("SELECT hashtext($1) AS h", [text])).rows[0]?.h;
  /** The templates of this format, this run's among them. */
  const ourTemplates = () =>
    names(
      "SELECT datname FROM pg_database WHERE datname ~ $1 AND shobj_description(oid, 'pg_database') = $2",
      [TEMPLATE, TEMPLATE_FORMAT],
    );
  /**
   * What another run of `prefix` left that may go: nothing while it holds its lock, since it drops
   * its own; its closed clones while a session is on one of its databases; all of it once nothing
   * is. A run of another format takes no lock, so only its closed clones go.
   */
  const leftBy = async (c: Client, prefix: string, ours: boolean) => {
    if (!ours) return clonesOf(prefix, true);
    let gone: string[] = [];
    await ifFree(c, `${RUN_LOCK}, ${await hashOf(c, prefix)}`, async () => {
      gone = await clonesOf(prefix, await busy(c, prefix));
    });
    return gone;
  };
  /** Of `templates`, those unused for a day (`USED_AT`). */
  const unused = (templates: string[]) =>
    names(
      `SELECT d.datname FROM pg_database d
         LEFT JOIN pg_db_role_setting s ON s.setdatabase = d.oid AND s.setrole = 0
        WHERE d.datname = ANY($1) AND coalesce(
          (SELECT substr(c, length($2) + 2) FROM unnest(s.setconfig) c WHERE starts_with(c, $2 || '='))::timestamptz,
          '-infinity') < now() - interval '${UNUSED_FOR}'`,
      [templates, USED_AT],
    );
  /**
   * Drops each template of older migrations: unused for a day, held by no run, and nothing left of
   * it. Each goes inside its own lock, one at a time, so a run that starts on it meanwhile waits on
   * its shared lock until the drop ends and then makes it again; stale templates are rare.
   */
  const dropStaleTemplates = async (c: Client, templates: string[]) => {
    for (const t of await unused(templates)) {
      await ifFree(c, `${TEMPLATE_LOCK}, ${await hashOf(c, t)}`, async () => {
        const left = await clonesOf(`${t}_`, false);
        if (left.length === 0 && !(await busy(c, t))) await drop([t]);
      });
    }
  };
  const sweep = async () => {
    const c = await client();
    return ifFree(c, SWEEP_LOCK, async () => {
      const ours = new Set(await ourTemplates());
      const runs = new Set(
        (await names("SELECT datname FROM pg_database WHERE datname ~ $1", [CLONE])).map(runOf),
      );
      runs.delete(own);
      const gone: string[] = [];
      // `<template>_<run>`: the template is all but the last nine characters.
      for (const prefix of runs)
        gone.push(...(await leftBy(c, prefix, ours.has(prefix.slice(0, -9)))));
      await drop(gone);
      ours.delete(template);
      await dropStaleTemplates(c, [...ours]);
    });
  };
  /**
   * A pass that drops this run's closed clones once two wait, so they share a checkpoint, or once
   * the one has waited `PAIR_WAIT_MS`.
   */
  const pairs = () => {
    /** When each of this run's closed clones was first seen. */
    let seen = new Map<string, number>();
    return async () => {
      const closed = await clonesOf(own, true);
      const now = Date.now();
      seen = new Map(closed.map((name) => [name, seen.get(name) ?? now]));
      const oldest = Math.min(now, ...seen.values());
      if (closed.length >= 2 || now - oldest >= PAIR_WAIT_MS) await drop(closed);
    };
  };
  const tolerant = (pass: () => Promise<unknown>) =>
    pass().catch((error: unknown) => console.warn("the test database reaper's pass failed", error));
  return {
    client,
    tick,
    sweep,
    start() {
      let stopped = false;
      const pass = pairs();
      const done = (async () => {
        await tolerant(sweep);
        while (!stopped) {
          await tolerant(pass);
          await sleep(1000);
        }
      })();
      return {
        async stop() {
          stopped = true;
          await done;
        },
      };
    },
    dropRun: async () => drop(await clonesOf(own, false), TEARDOWN_CONNECTIONS),
    async end() {
      for (const held of [open, spare]) await (await held?.catch(() => undefined))?.end();
      open = undefined;
      spare = undefined;
    },
  };
}
