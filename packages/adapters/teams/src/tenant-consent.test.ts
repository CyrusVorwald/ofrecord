import type { Server } from "node:http";
import { serve, tenantConsentContract } from "@ofrecord/ports/testing";
import { afterAll, beforeAll } from "vitest";
import { fakeTeams } from "./fake.ts";
import { microsoftTenantConsent } from "./tenant-consent.ts";

/**
 * Claiming an Organization's tenant (static review SB-1) against the fake Teams' Entra, by the
 * port's contract: the admin consent page names the tenant, the sign-in to it proves the
 * administrator is of it, and the app's own token there proves the consent.
 */
const APP_ID = "00000000-0000-4000-8000-0000000000aa";
let server: Server;
let origin = "";
let fake: ReturnType<typeof fakeTeams>;

/** What Entra's token endpoint answers the app in place of the fake's, for the contract. */
let withdrawn = false;
let away = false;
async function entra(request: Request): Promise<Response | undefined> {
  if (!new URL(request.url).pathname.endsWith("/oauth2/v2.0/token")) return undefined;
  const form = new URLSearchParams(await request.clone().text());
  if (form.get("grant_type") !== "client_credentials") return undefined;
  if (away) return new Response(null, { status: 503 });
  // Entra's answer for an app with no service principal in the tenant.
  if (withdrawn)
    return Response.json(
      {
        error: "unauthorized_client",
        error_description:
          "AADSTS700016: Application with identifier was not found in the directory.",
      },
      { status: 400 },
    );
  return undefined;
}

beforeAll(async () => {
  let handle: (r: Request) => Promise<Response> = async () => new Response(null, { status: 503 });
  const served = await serve(async (request) => (await entra(request)) ?? handle(request));
  server = served.server;
  origin = served.origin;
  fake = fakeTeams({ publicUrl: origin, appId: APP_ID, botEndpoint: `${origin}/bot` });
  handle = (request) => fake.surface.fetch(request);
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));

// A fresh adapter each case: its app token is held per tenant, so a withdrawal is read anew.
const port = () =>
  microsoftTenantConsent({
    cloud: fake.cloud,
    appId: APP_ID,
    appSecret: "secret",
    clock: { now: () => new Date() },
  });
const redirectUri = () => `${origin}/microsoft/consented`;
const follow = async (url: string) =>
  new URL((await fetch(url, { redirect: "manual" })).headers.get("location") ?? "").searchParams;

tenantConsentContract("microsoft on the fake Entra", () => {
  withdrawn = false;
  away = false;
  return {
    port: port(),
    tenant: fake.graph.teamsTenantId,
    redirectUri: redirectUri(),
    follow,
    withdraw: () => {
      withdrawn = true;
    },
    outage: () => {
      away = true;
    },
  };
});
