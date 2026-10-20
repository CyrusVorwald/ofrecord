import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { isPortError } from "@ofrecord/ports";
import { serve } from "@ofrecord/ports/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeTeams } from "./fake.ts";
import { microsoftTenantConsent } from "./tenant-consent.ts";

/**
 * Claiming an Organization's tenant (static review SB-1) against the fake Teams' Entra: the admin
 * consent page names the tenant, the sign-in to it proves the administrator is of it, and the
 * app's own token there proves the consent.
 */
const APP_ID = "00000000-0000-4000-8000-0000000000aa";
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
afterAll(() => new Promise<void>((done) => server.close(() => done())));

const port = () =>
  microsoftTenantConsent({
    cloud: fake.cloud,
    appId: APP_ID,
    appSecret: "secret",
    clock: { now: () => new Date() },
  });
const verifier = "a-verifier-of-at-least-forty-three-characters-long-xyz";
const redirectUri = () => `${origin}/microsoft/consented`;
const follow = async (url: string) =>
  new URL((await fetch(url, { redirect: "manual" })).headers.get("location") ?? "");

describe("a tenant claimed through its administrator's consent", () => {
  it("names the tenant consented, then proves it by a sign-in there and the app's own token", async () => {
    const consent = port();
    const back = await follow(consent.consentUrl({ state: "s1", redirectUri: redirectUri() }));
    expect(back.searchParams.get("admin_consent")).toBe("True");
    const tenant = back.searchParams.get("tenant") ?? "";
    expect(tenant).toBe(fake.graph.teamsTenantId);
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const signedIn = await follow(
      consent.signInUrl({
        tenant,
        state: "s2",
        challenge,
        nonce: "n1",
        redirectUri: redirectUri(),
      }),
    );
    const code = signedIn.searchParams.get("code") ?? "";
    expect(
      await consent.confirm({ tenant, code, verifier, nonce: "n1", redirectUri: redirectUri() }),
    ).toMatchObject({ tenantId: tenant, subject: expect.any(String) });
  });

  it("refuses a sign-in whose nonce is not the one sealed, or whose tenant is not the one named", async () => {
    const consent = port();
    const tenant = fake.graph.teamsTenantId;
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const codeFor = async () =>
      (
        await follow(
          consent.signInUrl({
            tenant,
            state: "s",
            challenge,
            nonce: "n1",
            redirectUri: redirectUri(),
          }),
        )
      ).searchParams.get("code") ?? "";
    await expect(
      consent.confirm({
        tenant,
        code: await codeFor(),
        verifier,
        nonce: "other",
        redirectUri: redirectUri(),
      }),
    ).rejects.toSatisfy((e) => isPortError(e, "invalid_input"));
    // The browser's word for the tenant, when another: Entra's token names the fake's own.
    await expect(
      consent.confirm({
        tenant: "11111111-1111-4111-8111-111111111111",
        code: await codeFor(),
        verifier,
        nonce: "n1",
        redirectUri: redirectUri(),
      }),
    ).rejects.toSatisfy((e) => isPortError(e));
  });
});
