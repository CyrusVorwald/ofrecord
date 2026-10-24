import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "pg";

/**
 * Drops the test clones finished files closed to connections (`database.ts`) as the run goes, any
 * run's, together, since each drop waits on a checkpoint of the whole cluster. `template` is the
 * template the run clones and `run` the run's 8 hex id, whose clones are `<template>_<run><8 hex>`.
 */
export interface Reaper {
  /** One pass: drops every closed clone. */
  tick(): Promise<void>;
  /** Polls each second until stopped. */
  start(): { stop(): Promise<void> };
  /** Drops every clone of the run left, a cut-off file's too, and keeps the template. */
  dropRun(): Promise<void>;
}

export function createReaper(adminUrl: string, template: string, run: string): Reaper {
  /**
   * This run's clones: the template's name, an underscore, the run's 8 hex characters, then 8 of
   * its file's own, so two runs on one template, or two files of one run, do not share a name.
   */
  const clones = () =>
    asAdmin(adminUrl, (client) =>
      client.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE starts_with(datname, $1 || '_' || $2)",
        [template, run],
      ),
    ).then((r) => r.rows.map((row) => row.datname));
  /**
   * Every closed clone, this run's or any other's: a file closes its clone only once done with it,
   * and nothing opens a closed one again, so a run killed before its teardown leaves nothing it
   * closed behind. Only a test clone's name, `ofrecord_test_<8 hex>_<16 hex>`, matches; a template,
   * an open clone, and every other database stay.
   */
  const closedClones = () =>
    asAdmin(adminUrl, (client) =>
      client.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE datname ~ '^ofrecord_test_[0-9a-f]{8}_[0-9a-f]{16}$' AND NOT datallowconn",
      ),
    ).then((r) => r.rows.map((row) => row.datname));
  const tick = async () => dropAll(adminUrl, await closedClones());
  return {
    tick,
    start() {
      let stopped = false;
      const done = (async () => {
        while (!stopped) {
          await tick();
          await sleep(1000);
        }
      })().catch((error: unknown) => console.warn("the test database reaper stopped", error));
      return {
        async stop() {
          stopped = true;
          await done;
        },
      };
    },
    dropRun: async () => dropAll(adminUrl, await clones()),
  };
}

/** Runs `fn` on a connection of its own as the cluster's administrator. */
async function asAdmin<T>(adminUrl: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/**
 * Drops `names` at once, each on its own connection. Each drop waits on a checkpoint of the whole
 * cluster, eight seconds and more under load, and drops that wait together share one: four took
 * 16 s at once and 42 s one after another.
 */
const dropAll = (adminUrl: string, names: string[]) =>
  Promise.allSettled(
    names.map((name) =>
      asAdmin(adminUrl, (client) => client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)),
    ),
  ).then((results) => {
    for (const r of results) if (r.status === "rejected") console.warn("could not drop", r.reason);
  });
