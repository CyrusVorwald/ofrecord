import { Client } from "pg";
import { inject } from "vitest";
import { type Fixture, seed } from "./fixture.ts";

declare module "vitest" {
  export interface ProvidedContext {
    templateUrl: string;
    /** The maintenance database as the role that made the template, which may end any session. */
    adminUrl: string;
    databaseNow: string;
  }
}

/** The template global setup migrated, one per run; undefined when DATABASE_URL is unset locally. */
export const templateUrl = (): string | undefined => inject("templateUrl");

/** The database's clock when global setup ran, an ISO timestamp, where the tests' clock starts. */
export const databaseNow = (): string => inject("databaseNow");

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
