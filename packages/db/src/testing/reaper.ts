import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";

/**
 * Drops the test databases runs are done with, on at most two connections to the maintenance
 * database that global setup (`setup.ts`) holds for the whole run, however many clones wait: K runs
 * at once with N closed clones each held K×N connections when each drop had its own. Each pass
 * drops this run's closed clones (`database.ts`), two at a time. A drop waits on a checkpoint of the
 * whole cluster, and drops that wait together share one, so one at a time doubled the db suite's
 * wall time (517 s against 259 s, measured the same evening); two connections a run is the fixed
 * bound, and a file never waits on its drop.
 *
 * The first connection holds the run's lock (`RUN_LOCK`, keyed by the template and the run's id)
 * and a shared lock on the template (`TEMPLATE_LOCK`) from before the run uses the template to the
 * run's end. Once per process a sweep, one process in the cluster at a time (`SWEEP_LOCK`), drops
 * what dead runs left: every closed clone, which nothing opens again; the open clones of a run whose
 * lock it can take and to which no session is connected, as when a run is killed before its
 * teardown; and a template of older migrations, unused for a day (`USED_AT`), that no run
 * holds, has no clone left, and nothing is connected to. Only templates marked `MIGRATED` and their clones are swept that far, so a run that
 * holds no such locks, a checkout from before them, is never taken for a dead one. Advisory locks
 * are local to a database, so every one is taken on the maintenance database.
 */
export interface Reaper {
  /** The first connection, opened and the run's locks taken on first use; setup's admin work runs on it. */
  client(): Promise<Client>;
  /** One pass: drops this run's closed clones, two at a time. */
  tick(): Promise<void>;
  /** Drops what dead runs left, unless another process is sweeping; answers whether it swept. */
  sweep(): Promise<boolean>;
  /** Sweeps once, then runs a pass each second until stopped. */
  start(): { stop(): Promise<void> };
  /** Drops every clone of the run left, a cut-off file's too, and keeps the template. */
  dropRun(): Promise<void>;
  /** Ends the connections, which lets go of the run's locks. */
  end(): Promise<void>;
}

/** Two-key advisory lock classes of their own, beside the migrator's 20306 (`migrate.ts`). */
export const RUN_LOCK = 20307;
export const SWEEP_LOCK = "20308, 0";
export const TEMPLATE_LOCK = 20309;
/** What a template's comment says once its migrations ran to the end. */
export const MIGRATED = "migrated";
/**
 * The setting on a template that says when a run last began on it. Another worktree's branch has
 * migrations of its own, so a template no run holds now may be one a worktree uses next; one unused
 * for a day is taken for one of older migrations.
 */
export const USED_AT = "ofrecord.test_used_at";
const UNUSED_FOR = "1 day";

const CLONE = "^ofrecord_test_[0-9a-f]{8}_[0-9a-f]{16}$";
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
  /** Drops `list`, two at a time, one on each connection. */
  const drop = async (list: string[]) => {
    const queue = [...list];
    const lane = async (on: () => Promise<Client>) => {
      for (let name = queue.shift(); name; name = queue.shift()) {
        const dropping = name;
        await on()
          .then((c) => c.query(`DROP DATABASE IF EXISTS ${dropping} WITH (FORCE)`))
          .catch((error: unknown) => console.warn("could not drop", dropping, error));
      }
    };
    await Promise.all(list.length > 1 ? [lane(client), lane(second)] : [lane(client)]);
  };
  /** The clones whose names start with `prefix`, closed ones only if `closedOnly`. */
  const clonesOf = (prefix: string, closedOnly: boolean) =>
    names(
      `SELECT datname FROM pg_database WHERE starts_with(datname, $1)${closedOnly ? " AND NOT datallowconn" : ""}`,
      [prefix],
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
  /** The marked templates other than this run's. */
  const otherTemplates = () =>
    names(
      `SELECT datname FROM pg_database WHERE datname ~ $1 AND datname <> $2
         AND shobj_description(oid, 'pg_database') = $3`,
      [TEMPLATE, template, MIGRATED],
    );
  const sweep = async () => {
    const c = await client();
    return ifFree(c, SWEEP_LOCK, async () => {
      await drop(
        await names("SELECT datname FROM pg_database WHERE datname ~ $1 AND NOT datallowconn", [
          CLONE,
        ]),
      );
      // A dead run's open clones: the runs are read from the clones of every marked template.
      const marked = [template, ...(await otherTemplates())];
      const runs = new Set<string>();
      for (const t of marked)
        for (const name of await clonesOf(`${t}_`, false)) runs.add(name.slice(0, -8));
      runs.delete(own);
      for (const prefix of runs) {
        await ifFree(c, `${RUN_LOCK}, ${await hashOf(c, prefix)}`, async () => {
          if (!(await busy(c, prefix))) await drop(await clonesOf(prefix, false));
        });
      }
      // A template of older migrations: unused for a day, held by no run, and nothing left of it.
      const stale = await names(
        `SELECT d.datname FROM pg_database d
           LEFT JOIN pg_db_role_setting s ON s.setdatabase = d.oid AND s.setrole = 0
          WHERE d.datname = ANY($1) AND coalesce(
            (SELECT substr(c, length($2) + 2) FROM unnest(s.setconfig) c WHERE starts_with(c, $2 || '='))::timestamptz,
            '-infinity') < now() - interval '${UNUSED_FOR}'`,
        [await otherTemplates(), USED_AT],
      );
      for (const t of stale) {
        await ifFree(c, `${TEMPLATE_LOCK}, ${await hashOf(c, t)}`, async () => {
          const left = await clonesOf(`${t}_`, false);
          if (left.length === 0 && !(await busy(c, t))) await drop([t]);
        });
      }
    });
  };
  const tolerant = (pass: () => Promise<unknown>) =>
    pass().catch((error: unknown) => console.warn("the test database reaper's pass failed", error));
  return {
    client,
    tick,
    sweep,
    start() {
      let stopped = false;
      const done = (async () => {
        await tolerant(sweep);
        while (!stopped) {
          await tolerant(tick);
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
    dropRun: async () => drop(await clonesOf(own, false)),
    async end() {
      for (const held of [open, spare]) await (await held?.catch(() => undefined))?.end();
      open = undefined;
      spare = undefined;
    },
  };
}
