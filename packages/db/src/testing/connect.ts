import { Client } from "pg";
import { inject } from "vitest";
import type { PoolLimits } from "../index.ts";
import { type Fixture, seed } from "./fixture.ts";

declare module "vitest" {
  export interface ProvidedContext {
    templateUrl: string;
    /** The maintenance database as the role that made the template, which may end any session. */
    adminUrl: string;
    databaseNow: string;
    /** This run's id, which names its clones and keys what it records (service coverage). */
    testRun: string;
  }
}

/**
 * The template global setup migrated, shared by every run of the same migrations; undefined when
 * DATABASE_URL is unset locally.
 */
export const templateUrl = (): string | undefined => inject("templateUrl");

/** This run's id, apart from every other run's on the same template. */
export const testRun = (): string | undefined => inject("testRun");

/** The database's clock when global setup ran, an ISO timestamp, where the tests' clock starts. */
export const databaseNow = (): string => inject("databaseNow");

/**
 * A test file's pool: the server's limits but at most four sessions, not ten (`serverPoolLimits`).
 * A file needs only the concurrency its own race tests use, the most a held lock, two commands
 * blocked on it, and the probe that sees them wait; the server's ten is a production sizing, and
 * every worktree's test files share one development cluster. A job worker on the same pool needs
 * its slots plus two, as graphile-worker sizes its pool, or its slots wait on the pool's clients
 * past the client wait and fail as busy: a worker on this pool runs at most two slots.
 */
export const testPoolLimits: Partial<PoolLimits> = { max: 4 };

let current: string | undefined;

/** This test file's own clone of the template (`database.ts`), or undefined without a database. */
export const databaseUrl = (): string | undefined => current;

export const useDatabase = (url: string): void => {
  current = url;
};

export async function connectOwner(): Promise<Client> {
  const client = new Client({ connectionString: databaseUrl() });
  await client.connect();
  return client;
}

export async function connectAndSeed(): Promise<{ client: Client; fixture: Fixture }> {
  const client = await connectOwner();
  const fixture = await seed(client);
  return { client, fixture };
}
