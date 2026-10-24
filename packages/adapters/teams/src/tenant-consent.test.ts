import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { isPortError } from "@ofrecord/ports";
import { serve, tenantConsentContract } from "@ofrecord/ports/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeTeams } from "./fake.ts";
import { microsoftTenantConsent } from "./tenant-consent.ts";

/**
 * Claiming an Organization's tenant (static review SB-1) against the fake Teams' Entra, by the
 * port's contract: the admin consent page names the tenant, the sign-in to it proves the
 * administrator is of it, and the app's own token there proves the consent.
 */
const APP_ID = "00000000-0000-4000-8000-0000000000aa";
const VERIFIER = "a-verifier-of-at-least-forty-three-characters-long-xyz";
let server: Server;
let origin = "";
let fake: ReturnType<typeof fakeTeams>;

beforeAll(async () => {
  let handle: (r: Request) => Promise<Response> = async () => new Response(null, { status: 503 });
  const served = await serve((request) => handle(request));
  server = served.server;
  origin = served.origin;
  fake = fakeTeams({ publicUrl: origin, appId: APP_ID, botEndpoint: `${origin}/bot` });
  handle = (request) => fake.surface.fetch(request);
});
afterAll(() => new Promise<void>((done) => server?.close(() => done())));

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

/** A fresh fake Teams, so a withdrawn consent or a scripted refusal stays in its own case. */
const fresh = () => {
  fake = fakeTeams({ publicUrl: origin, appId: APP_ID, botEndpoint: `${origin}/bot` });
  return fake;
};

tenantConsentContract("microsoft on the fake Entra", () => {
  const { graph } = fresh();
  return {
    port: port(),
    tenant: graph.teamsTenantId,
    redirectUri: redirectUri(),
    follow,
    withdraw: () => graph.withdrawConsent(graph.teamsTenantId),
    outage: () => graph.refuseNextToken(new Response(null, { status: 503 })),
  };
});

describe("a tenant claimed through Entra", () => {
  it.each([
    [
      "invalid_scope",
      "AADSTS70011: The provided value for the input parameter 'scope' is not valid.",
    ],
    [
      "invalid_resource",
      "AADSTS500011: The resource principal named https://graph.example was not found in the tenant.",
    ],
  ])(
    "reads Entra's error, so a 400 %s, which is not about consent, is provider_error",
    async (code, said) => {
      fresh();
      const consent = port();
      const tenant = fake.graph.teamsTenantId;
      const signIn = consent.signInUrl({
        tenant,
        state: "s",
        challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
        nonce: "n-1",
        redirectUri: redirectUri(),
      });
      const code1 = (await follow(signIn)).get("code") ?? "";
      fake.graph.refuseNextToken(
        Response.json({ error: code, error_description: said }, { status: 400 }),
      );
      const error = await consent
        .confirm({
          tenant,
          code: code1,
          verifier: VERIFIER,
          nonce: "n-1",
          redirectUri: redirectUri(),
        })
        .catch((e: unknown) => e);
      expect(isPortError(error, "provider_error"), String(error)).toBe(true);
    },
  );
});
