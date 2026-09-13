import { Client } from "pg";
import { inject } from "vitest";
import { type Fixture, seed } from "./fixture.ts";

/** The throwaway database from global setup, or undefined when DATABASE_URL is not set locally. */
export const databaseUrl = (): string | undefined => {
  try {
    return inject("databaseUrl");
  } catch {
    return undefined;
  }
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
