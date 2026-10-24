import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { afterAll, afterEach, describe, expect, inject, it, vi } from "vitest";
import { databaseUrl } from "./connect.ts";
import {
  createReaper,
  type Reaper,
  RUN_LOCK,
  SWEEP_LOCK,
  TEMPLATE_FORMAT,
  TEMPLATE_LOCK,
  USED_AT,
} from "./reaper.ts";

/** Each drop waits on a checkpoint of the whole cluster, seconds apiece under load. */
const slow = { timeout: 120_000 };

/**
 * Global setup's reaper (`setup.ts`), against the cluster the suite runs on: it drops this run's
 * closed clones two at a time over its two connections, and a sweep, one process at a time, drops
 * any run's closed clones, a dead run's open ones, and a template of older migrations no run holds.
 * Each test makes empty databases of its own from template0, named as templates and clones are.
 * Other worktrees' reapers share the cluster, so a test reads what this process asked to drop, and
 * waits its turn at the sweep lock.
 */
describe.skipIf(!databaseUrl())("the test database reaper", () => {
  const hex = (bytes = 4) => randomBytes(bytes).toString("hex");
  const made = new Set<string>();
  const reapers: Reaper[] = [];
  let admin: Client | undefined;

  const sql = async (statement: string, values: unknown[] = []) => {
    if (!admin) {
      admin = new Client({ connectionString: inject("adminUrl") });
      await admin.connect();
    }
    return admin.query(statement, values);
  };
  /** Creates `name`: a closed clone, an open one, or a migrated template, last used `usedAt`. */
  const database = async (
    name: string,
    how: "closed" | "open" | "template" = "closed",
    usedAt = new Date(0).toISOString(),
  ) => {
    made.add(name);
    await sql(`CREATE DATABASE ${name} TEMPLATE template0`);
    if (how === "closed") await sql(`ALTER DATABASE ${name} ALLOW_CONNECTIONS false`);
    if (how === "template") {
      await sql(`COMMENT ON DATABASE ${name} IS '${TEMPLATE_FORMAT}'`);
      await sql(`ALTER DATABASE ${name} SET ${USED_AT} = '${usedAt}'`);
    }
    return name;
  };
  const template = () => `ofrecord_test_${hex()}`;
  /** A clone of `run`, a template's name, an underscore, and the run's id. */
  const clone = (run: string, how: "closed" | "open" = "closed") => database(`${run}${hex()}`, how);
  const existing = async (names: string[]) =>
    (
      await sql("SELECT datname FROM pg_database WHERE datname = ANY($1) ORDER BY datname", [names])
    ).rows.map((r: { datname: string }) => r.datname);
  const reaperFor = (tpl: string, run: string) => {
    const reaper = createReaper(inject("adminUrl"), tpl, run);
    reapers.push(reaper);
    return reaper;
  };
  /** What this process asks Postgres to drop from now on. */
  const drops = () => {
    const query = vi.spyOn(Client.prototype, "query");
    return () =>
      query.mock.calls
        .map(([statement]) => (typeof statement === "string" ? statement : ""))
        .filter((statement) => statement.startsWith("DROP DATABASE"));
  };
  const dropOf = (name: string) => `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`;
  /** Sweeps once another worktree's sweep, if one is running, lets go of the lock. */
  const sweepNow = (reaper: Reaper) =>
    vi.waitFor(async () => expect(await reaper.sweep()).toBe(true), {
      timeout: 100_000,
      interval: 500,
    });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const reaper of reapers.splice(0)) await reaper.end();
  });
  // What a test kept is left as a dead run leaves it, closed clones and old templates no one holds,
  // for the next sweep: dropping each here would wait on a checkpoint apiece.
  afterAll(async () => {
    for (const name of await existing([...made])) {
      await sql(
        /_[0-9a-f]{16}$/.test(name)
          ? `ALTER DATABASE ${name} ALLOW_CONNECTIONS false`
          : `COMMENT ON DATABASE ${name} IS '${TEMPLATE_FORMAT}'`,
      );
    }
    await admin?.end();
  });

  it("drops this run's closed clones and leaves another run's", slow, async () => {
    const tpl = template();
    const run = hex();
    const own = await clone(`${tpl}_${run}`);
    await clone(`${tpl}_${hex()}`);
    const dropped = drops();
    await reaperFor(tpl, run).tick();
    expect(dropped()).toEqual([dropOf(own)]);
    expect(await existing([own])).toEqual([]);
  });

  it("drops two at a time over the two connections it holds", slow, async () => {
    const tpl = template();
    const run = hex();
    const reaper = reaperFor(tpl, run);
    const connect = vi.spyOn(Client.prototype, "connect");
    for (let pass = 0; pass < 2; pass++) {
      const clones = [];
      // Two, so the old one-connection-per-drop reaper opens three: one per name and its list.
      for (let i = 0; i < 2; i++) clones.push(await clone(`${tpl}_${run}`));
      connect.mockClear();
      await reaper.tick();
      expect(await existing(clones)).toEqual([]);
      // The first pass opens the reaper's two connections, the second none.
      expect(connect.mock.calls.length).toBeLessThanOrEqual(2 - 2 * pass);
    }
  });

  it(
    "sweeps any run's closed clones only under the sweep lock, one for the cluster",
    slow,
    async () => {
      const closed = await clone(`${template()}_${hex()}`);
      // A run from before the locks: its template carries no mark, so neither it nor its clone goes.
      const unmarked = await database(template(), "open");
      const open = await clone(`${unmarked}_${hex()}`, "open");
      const reaper = reaperFor(template(), hex());
      // The test's own connection is on the maintenance database, as every sweeper's is.
      await sql(`SELECT pg_advisory_lock(${SWEEP_LOCK})`);
      const whileHeld = drops();
      expect(await reaper.sweep()).toBe(false);
      expect(whileHeld()).toEqual([]);
      await sql(`SELECT pg_advisory_unlock(${SWEEP_LOCK})`);
      vi.restoreAllMocks();
      const dropped = drops();
      await sweepNow(reaper);
      expect(dropped()).not.toContain(dropOf(open));
      expect(dropped()).not.toContain(dropOf(unmarked));
      expect(await existing([closed, open, unmarked])).toEqual([open, unmarked].sort());
    },
  );

  it(
    "drops the open clones of a run no process holds and nothing is connected to",
    slow,
    async () => {
      const tpl = await database(template(), "template", new Date().toISOString());
      const dead = `${tpl}_${hex()}`;
      const held = `${tpl}_${hex()}`;
      const busy = `${tpl}_${hex()}`;
      const deadClones = [await clone(dead, "open"), await clone(dead, "open")];
      const heldClone = await clone(held, "open");
      const busyClone = await clone(busy, "open");
      await sql(`SELECT pg_advisory_lock(${RUN_LOCK}, hashtext($1))`, [held]);
      const session = new Client({
        connectionString: new URL(`/${busyClone}`, inject("adminUrl")).href,
      });
      await session.connect();
      try {
        await sweepNow(reaperFor(template(), hex()));
        expect(await existing([...deadClones, heldClone, busyClone])).toEqual(
          [heldClone, busyClone].sort(),
        );
      } finally {
        await session.end();
        await sql(`SELECT pg_advisory_unlock(${RUN_LOCK}, hashtext($1))`, [held]);
      }
    },
  );

  it(
    "drops a template of older migrations unused for a day that no run holds and nothing is left of",
    slow,
    async () => {
      const old = await database(template(), "template");
      const recent = await database(template(), "template", new Date().toISOString());
      const held = await database(template(), "template");
      const withClone = await database(template(), "template");
      const left = await clone(`${withClone}_${hex()}`, "open");
      await sql(`SELECT pg_advisory_lock(${RUN_LOCK}, hashtext($1))`, [left.slice(0, -8)]);
      await sql(`SELECT pg_advisory_lock_shared(${TEMPLATE_LOCK}, hashtext($1))`, [held]);
      try {
        await sweepNow(reaperFor(template(), hex()));
        expect(await existing([old, recent, held, withClone, left])).toEqual(
          [recent, held, withClone, left].sort(),
        );
      } finally {
        await sql(`SELECT pg_advisory_unlock_shared(${TEMPLATE_LOCK}, hashtext($1))`, [held]);
        await sql(`SELECT pg_advisory_unlock(${RUN_LOCK}, hashtext($1))`, [left.slice(0, -8)]);
      }
    },
  );
  it(
    "never sweeps a template of another format, or a clone of it no session is on",
    slow,
    async () => {
      // A run on code from before the run locks marks its template so and takes no lock.
      const other = await database(template(), "open");
      await sql(`COMMENT ON DATABASE ${other} IS 'migrated'`);
      const live = await clone(`${other}_${hex()}`, "open");
      const dropped = drops();
      await sweepNow(reaperFor(template(), hex()));
      expect(dropped()).not.toContain(dropOf(live));
      expect(dropped()).not.toContain(dropOf(other));
      expect(await existing([other, live])).toEqual([other, live].sort());
    },
  );
  it(
    "never drops a stale template a run has taken while the sweep was dropping another",
    slow,
    async () => {
      const stale = [
        await database(template(), "template"),
        await database(template(), "template"),
      ];
      const starting = new Client({ connectionString: inject("adminUrl") });
      await starting.connect();
      // An open ALTER DATABASE holds each template's lock, so the sweep's first drop waits on it
      // however fast the cluster drops, until the run below has started.
      const blocking = new Client({ connectionString: inject("adminUrl") });
      await blocking.connect();
      await blocking.query("BEGIN");
      for (const t of stale)
        await blocking.query(`ALTER DATABASE ${t} SET ofrecord.test_blocked = 'on'`);
      const held: string[] = [];
      try {
        // As soon as the sweep drops one of them, a run starts on every one it can, as setup does.
        const racing = vi.waitFor(
          async () => {
            const { rows } = await sql(
              "SELECT query FROM pg_stat_activity WHERE state = 'active' AND query LIKE 'DROP DATABASE%'",
            );
            expect(
              rows.some((r: { query: string }) => stale.some((t) => r.query.includes(t))),
            ).toBe(true);
          },
          { timeout: 100_000, interval: 20 },
        );
        const sweeping = sweepNow(reaperFor(template(), hex()));
        await racing;
        for (const t of stale) {
          const { rows } = await starting.query<{ ok: boolean }>(
            `SELECT pg_try_advisory_lock_shared(${TEMPLATE_LOCK}, hashtext($1)) AS ok`,
            [t],
          );
          if (rows[0]?.ok) held.push(t);
        }
        await blocking.query("ROLLBACK");
        await sweeping;
        expect(held.length).toBeGreaterThan(0);
        expect(await existing(held)).toEqual([...held].sort());
      } finally {
        await blocking.end();
        await starting.end();
      }
    },
  );
});
