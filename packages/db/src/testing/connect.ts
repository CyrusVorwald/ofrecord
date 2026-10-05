import { Client } from "pg";
import { inject } from "vitest";
import { type Fixture, seed } from "./fixture.ts";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

/** The throwaway database from global setup, or undefined when DATABASE_URL is not set locally. */
export const databaseUrl = (): string | undefined => inject("databaseUrl");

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
