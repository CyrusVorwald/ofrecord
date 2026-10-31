import { isPortError } from "@ofrecord/ports";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { entraOf, oidcIdentity } from "./oidc.ts";
import { type FakeProvider, startFakeProvider } from "./testing/fake-provider.ts";

const clock = { now: () => new Date() };
const redirectUri = "http://localhost:3000/auth/callback";

/** Follows the provider's redirect without a browser. */
async function authorize(url: string): Promise<URL> {
  const response = await fetch(url, { redirect: "manual" });
  expect(response.status).toBe(302);
  return new URL(response.headers.get("location") as string);
}

describe("oidc identity", () => {
  let provider: FakeProvider;
  beforeEach(async () => {
    provider = await startFakeProvider();
  });
  afterEach(async () => {
    await provider?.close();
  });

  const identity = (at = clock) =>
    oidcIdentity({
      issuer: provider.issuer,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret,
      clock: at,
      allowInsecureRequests: true,
    });
  const discoveries = () =>
    provider.requests.filter((r) => r.path.endsWith("openid-configuration")).length;

  it("starts a sign-in with PKCE, state, and nonce", async () => {
    const start = await identity().beginSignIn({ redirectUri, loginHint: "ada@example.com" });
    const url = new URL(start.url);
    expect(url.origin + url.pathname).toBe(`${provider.issuer}/authorize`);
    expect(url.searchParams.get("client_id")).toBe(provider.clientId);
    expect(url.searchParams.get("redirect_uri")).toBe(redirectUri);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("state")).toBe(start.state);
    expect(url.searchParams.get("nonce")).toBe(start.nonce);
    expect(url.searchParams.get("login_hint")).toBe("ada@example.com");
    expect(url.searchParams.get("prompt")).toBeNull();
    expect(start.codeVerifier.length).toBeGreaterThanOrEqual(43);
    const again = await identity().beginSignIn({ redirectUri });
    expect(again.state).not.toBe(start.state);
    expect(again.nonce).not.toBe(start.nonce);
  });

  it("asks the provider for credentials again when told to", async () => {
    const start = await identity().beginSignIn({ redirectUri, prompt: "login" });
    expect(new URL(start.url).searchParams.get("prompt")).toBe("login");
  });

  it("completes a sign-in and returns the validated claims", async () => {
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    const callbackUrl = await authorize(start.url);
    const { idToken, ...claims } = await id.completeSignIn({ redirectUri, callbackUrl, ...start });
    expect(claims).toEqual({
      issuer: provider.issuer,
      subject: "user-123",
      email: "approver@example.com",
      emailVerified: true,
      name: "Ada Approver",
    });
    // The raw token is kept for the sign-out hint and never read for claims.
    expect(idToken?.split(".")).toHaveLength(3);
    const token = provider.requests.find((r) => r.path === "/token")?.body;
    expect(token?.get("client_secret")).toBe(provider.clientSecret);
    expect(token?.get("code_verifier")).toBe(start.codeVerifier);
  });

  it("omits optional claims the provider does not send", async () => {
    provider.shape = ({ email: _e, email_verified: _v, name: _n, ...rest }) => rest;
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    const claims = await id.completeSignIn({
      redirectUri,
      callbackUrl: await authorize(start.url),
      ...start,
    });
    expect(claims).toMatchObject({ issuer: provider.issuer, subject: "user-123" });
    expect(claims.idToken?.split(".")).toHaveLength(3);
  });

  it("keeps the person's name, from name or from their given and family names", async () => {
    const named = async (shape: (c: Record<string, unknown>) => Record<string, unknown>) => {
      provider.shape = shape;
      const id = identity();
      const start = await id.beginSignIn({ redirectUri });
      return (
        await id.completeSignIn({ redirectUri, callbackUrl: await authorize(start.url), ...start })
      ).name;
    };
    expect(await named((c) => ({ ...c, name: "  Ana   Ruiz " }))).toBe("Ana Ruiz");
    expect(
      await named(({ name: _n, ...c }) => ({ ...c, given_name: "Ana", family_name: "Ruiz" })),
    ).toBe("Ana Ruiz");
    expect(await named((c) => ({ ...c, name: 7 }))).toBeUndefined();
  });

  it("keeps how the person signed in, when the provider says, and drops what is malformed", async () => {
    provider.shape = (c) => ({ ...c, amr: ["pwd", "otp"], acr: "phr", auth_time: 1_780_000_000 });
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    const claims = await id.completeSignIn({
      redirectUri,
      callbackUrl: await authorize(start.url),
      ...start,
    });
    expect(claims).toMatchObject({
      authMethods: ["pwd", "otp"],
      authContextClass: "phr",
      authTime: new Date(1_780_000_000_000),
    });
    // oauth4webapi refuses a token whose auth_time is not a number, so only amr and acr are tried.
    provider.shape = (c) => ({ ...c, amr: "pwd", acr: "" });
    const again = identity();
    const next = await again.beginSignIn({ redirectUri });
    const bad = await again.completeSignIn({
      redirectUri,
      callbackUrl: await authorize(next.url),
      ...next,
    });
    expect(bad).not.toHaveProperty("authMethods");
    expect(bad).not.toHaveProperty("authContextClass");
    expect(bad).not.toHaveProperty("authTime");
  });

  it("refuses a callback whose state differs", async () => {
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    const callbackUrl = await authorize(start.url);
    await expect(
      id.completeSignIn({ redirectUri, callbackUrl, ...start, state: "other" }),
    ).rejects.toSatisfy((e) => isPortError(e, "state_mismatch"));
  });

  it("refuses an ID token whose nonce differs", async () => {
    provider.shape = (c) => ({ ...c, nonce: "other" });
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    await expect(
      id.completeSignIn({ redirectUri, callbackUrl: await authorize(start.url), ...start }),
    ).rejects.toSatisfy((e) => isPortError(e, "nonce_mismatch"));
  });

  for (const [name, shape] of [
    ["another issuer", (c: Record<string, unknown>) => ({ ...c, iss: "https://other.example" })],
    ["another audience", (c: Record<string, unknown>) => ({ ...c, aud: "someone-else" })],
    ["an expired token", (c: Record<string, unknown>) => ({ ...c, exp: (c.iat as number) - 120 })],
    ["a token without a subject", ({ sub: _s, ...c }: Record<string, unknown>) => c],
  ] as const) {
    it(`refuses ${name}`, async () => {
      provider.shape = shape;
      const id = identity();
      const start = await id.beginSignIn({ redirectUri });
      await expect(
        id.completeSignIn({ redirectUri, callbackUrl: await authorize(start.url), ...start }),
      ).rejects.toSatisfy((e) => isPortError(e, "invalid_token"));
    });
  }

  it("refuses a token signed with a key the provider does not publish", async () => {
    provider.unpublishedKey = true;
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    await expect(
      id.completeSignIn({ redirectUri, callbackUrl: await authorize(start.url), ...start }),
    ).rejects.toSatisfy((e) => isPortError(e, "invalid_token"));
  });

  it("refuses an ID token whose signature does not decode, rather than calling the provider away", async () => {
    // oauth4webapi throws a TypeError with an ERR_INVALID_ARG_ code for it, which is not fetch's.
    provider.idToken = (jwt) => `${jwt.slice(0, jwt.lastIndexOf("."))}.!!!`;
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    await expect(
      id.completeSignIn({ redirectUri, callbackUrl: await authorize(start.url), ...start }),
    ).rejects.toSatisfy((e) => isPortError(e, "invalid_token") || isPortError(e, "provider_error"));
  });

  it("reports the provider's own refusals", async () => {
    provider.authorizationError = "access_denied";
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    const denied = await authorize(start.url);
    await expect(
      id.completeSignIn({ redirectUri, callbackUrl: denied, ...start }),
    ).rejects.toSatisfy(
      (e) =>
        isPortError(e, "provider_error") &&
        e.message === "The identity provider refused the sign-in (access_denied).",
    );
    // A code that is not a plain word is not repeated.
    provider.authorizationError = "<b>call 555</b>";
    const hostile = await id.beginSignIn({ redirectUri });
    await expect(
      id.completeSignIn({ redirectUri, callbackUrl: await authorize(hostile.url), ...hostile }),
    ).rejects.toSatisfy(
      (e) =>
        isPortError(e, "provider_error") &&
        e.message === "The identity provider refused the sign-in.",
    );

    delete provider.authorizationError;
    provider.tokenError = { status: 401, error: "invalid_client" };
    const second = await id.beginSignIn({ redirectUri });
    await expect(
      id.completeSignIn({ redirectUri, callbackUrl: await authorize(second.url), ...second }),
    ).rejects.toSatisfy((e) => isPortError(e, "provider_error"));
  });

  it("tells a provider that is away from one that refuses: unreachable, failing, or saying so", async () => {
    const id = identity();
    const away = async () => {
      const start = await id.beginSignIn({ redirectUri });
      await expect(
        id.completeSignIn({ redirectUri, callbackUrl: await authorize(start.url), ...start }),
      ).rejects.toSatisfy((e) => isPortError(e, "unavailable"));
    };
    provider.tokenError = { status: 503, error: "temporarily_unavailable" };
    await away();
    delete provider.tokenError;
    provider.tokenBody = { status: 502, text: "Bad gateway" };
    await away();
    delete provider.tokenBody;
    provider.authorizationError = "temporarily_unavailable";
    await away();
    delete provider.authorizationError;
    // Discovery read, then the provider goes away before the code is exchanged.
    const start = await id.beginSignIn({ redirectUri });
    const callbackUrl = await authorize(start.url);
    await provider.close();
    await expect(id.completeSignIn({ redirectUri, callbackUrl, ...start })).rejects.toSatisfy((e) =>
      isPortError(e, "unavailable"),
    );
    provider = await startFakeProvider();
  });

  it("never echoes the code or a token in a message", async () => {
    provider.shape = (c) => ({ ...c, aud: "someone-else" });
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    const callbackUrl = await authorize(start.url);
    const error = (await id
      .completeSignIn({ redirectUri, callbackUrl, ...start })
      .catch((e: Error) => e)) as Error;
    expect(error.message).not.toContain(callbackUrl.searchParams.get("code"));
    expect(error.message).not.toContain("eyJ");
  });

  it("refuses to start when discovery fails", async () => {
    const closed = await startFakeProvider();
    await closed.close();
    const unreachable = oidcIdentity({
      issuer: closed.issuer,
      clientId: "c",
      clientSecret: "s",
      clock,
      allowInsecureRequests: true,
    });
    await expect(unreachable.beginSignIn({ redirectUri })).rejects.toSatisfy((e) =>
      isPortError(e, "unavailable"),
    );
  });

  it("refuses a discovery document without a token endpoint", async () => {
    provider.discovery = ({ token_endpoint: _t, ...doc }) => doc;
    await expect(identity().beginSignIn({ redirectUri })).rejects.toSatisfy((e) =>
      isPortError(e, "unavailable"),
    );
  });

  it("refuses a token response that is not JSON", async () => {
    provider.tokenBody = { status: 200, text: "not json" };
    const id = identity();
    const start = await id.beginSignIn({ redirectUri });
    await expect(
      id.completeSignIn({ redirectUri, callbackUrl: await authorize(start.url), ...start }),
    ).rejects.toSatisfy((e) => isPortError(e, "provider_error"));
  });

  it("shares one discovery request between concurrent calls", async () => {
    const id = identity();
    await Promise.all([id.beginSignIn({ redirectUri }), id.beginSignIn({ redirectUri })]);
    expect(discoveries()).toBe(1);
  });

  it("reads discovery again once the injected clock passes the hour", async () => {
    let offset = 0;
    const id = identity({ now: () => new Date(Date.now() + offset) });
    await id.beginSignIn({ redirectUri });
    await id.beginSignIn({ redirectUri });
    expect(discoveries()).toBe(1);
    offset = 3600_000 + 1000;
    await id.beginSignIn({ redirectUri });
    // Read beside the call, which the document held still serves.
    await expect.poll(discoveries).toBe(2);
  });

  /** The provider's discovery as it is, answering 503, or never answering until the call gives up. */
  let discovery: "up" | "down" | "stalled" = "up";
  const flaky = (at: { now: () => Date }) =>
    oidcIdentity({
      issuer: provider.issuer,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret,
      clock: at,
      allowInsecureRequests: true,
      fetch: (url, init) => {
        if (!String(url).endsWith("openid-configuration") || discovery === "up")
          return fetch(url, init);
        if (discovery === "down") return Promise.resolve(new Response("", { status: 503 }));
        return new Promise((_, fail) =>
          init?.signal?.addEventListener("abort", () => fail(init.signal?.reason)),
        );
      },
    });

  it("serves the discovery document it holds when a read past the hour fails, and takes a later one", async () => {
    discovery = "up";
    let offset = 0;
    const id = flaky({ now: () => new Date(Date.now() + offset) });
    await id.beginSignIn({ redirectUri });
    discovery = "down";
    offset = 3600_000 + 1000;
    const held = new URL((await id.beginSignIn({ redirectUri })).url);
    expect(held.origin + held.pathname).toBe(`${provider.issuer}/authorize`);
    expect(await id.signOutUrl({ postSignOutRedirectUri: "http://localhost:3000/" })).toContain(
      `${provider.issuer}/logout`,
    );
    // Once the provider answers again, a read beside a later call takes the new document.
    discovery = "up";
    provider.discovery = (doc) => ({ ...doc, authorization_endpoint: `${provider.issuer}/moved` });
    offset += 6000;
    await id.beginSignIn({ redirectUri });
    await expect
      .poll(async () => new URL((await id.beginSignIn({ redirectUri })).url).pathname)
      .toBe("/moved");
  });

  it("does not hold a sign-in on a read past the hour that never answers", async () => {
    discovery = "up";
    let offset = 0;
    const id = flaky({ now: () => new Date(Date.now() + offset) });
    await id.beginSignIn({ redirectUri });
    discovery = "stalled";
    offset = 3600_000 + 1000;
    const started = performance.now();
    await id.beginSignIn({ redirectUri });
    expect(performance.now() - started).toBeLessThan(1000);
    discovery = "up";
  });

  it("checks the token's times against the injected clock", async () => {
    // The provider's token lasts five minutes by the system clock; an hour later it has expired.
    const id = identity({ now: () => new Date(Date.now() + 3600_000) });
    const start = await id.beginSignIn({ redirectUri });
    await expect(
      id.completeSignIn({ redirectUri, callbackUrl: await authorize(start.url), ...start }),
    ).rejects.toSatisfy((e) => isPortError(e, "invalid_token"));
  });

  it("refuses an insecure issuer unless allowed", async () => {
    const strict = oidcIdentity({
      issuer: provider.issuer,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret,
      clock,
    });
    await expect(strict.beginSignIn({ redirectUri })).rejects.toSatisfy((e) =>
      isPortError(e, "unavailable"),
    );
  });

  it("builds the sign-out URL when the provider offers one", async () => {
    const url = await identity().signOutUrl({ postSignOutRedirectUri: "http://localhost:3000/" });
    const parsed = new URL(url as string);
    expect(parsed.origin + parsed.pathname).toBe(`${provider.issuer}/logout`);
    expect(parsed.searchParams.get("client_id")).toBe(provider.clientId);
    expect(parsed.searchParams.get("post_logout_redirect_uri")).toBe("http://localhost:3000/");
    expect(parsed.searchParams.has("id_token_hint")).toBe(false);
    // The ID token the session kept names whom to sign out (RP-Initiated Logout 1.0, section 2).
    const hinted = await identity().signOutUrl({
      postSignOutRedirectUri: "http://localhost:3000/",
      idTokenHint: "a.b.c",
    });
    expect(new URL(hinted as string).searchParams.get("id_token_hint")).toBe("a.b.c");
    provider.discovery = ({ end_session_endpoint: _e, ...doc }) => doc;
    expect(
      await identity().signOutUrl({ postSignOutRedirectUri: "http://localhost:3000/" }),
    ).toBeNull();
  });

  it("uses the injected fetch and gives every request its own deadline", async () => {
    const seen: string[] = [];
    const signals: unknown[] = [];
    const id = oidcIdentity({
      issuer: provider.issuer,
      clientId: provider.clientId,
      clientSecret: provider.clientSecret,
      clock,
      allowInsecureRequests: true,
      fetch: ((input: string | URL | Request, init?: RequestInit) => {
        seen.push(String(input));
        signals.push(init?.signal);
        return fetch(input, init);
      }) as typeof fetch,
    });
    const start = await id.beginSignIn({ redirectUri });
    await id.completeSignIn({ redirectUri, callbackUrl: await authorize(start.url), ...start });
    expect(seen).toEqual([
      `${provider.issuer}/.well-known/openid-configuration`,
      `${provider.issuer}/token`,
      `${provider.issuer}/jwks`,
    ]);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
    expect(new Set(signals).size).toBe(3);
  });
});

describe("the Entra tenant and object of a sign-in (ADR 0014)", () => {
  it("reads tid and oid only from a token Microsoft's sign-in hosts issued", () => {
    const claims = { tid: "tenant-1", oid: "object-1" };
    expect(entraOf({ ...claims, iss: "https://login.microsoftonline.com/tenant-1/v2.0" })).toEqual({
      tenantId: "tenant-1",
      objectId: "object-1",
    });
    expect(
      entraOf({ ...claims, iss: "https://login.microsoftonline.us/tenant-1/v2.0" })?.tenantId,
    ).toBe("tenant-1");
    expect(entraOf({ ...claims, iss: "https://idp.example/realms/ofrecord" })).toBeUndefined();
    expect(
      entraOf({ tid: "tenant-1", iss: "https://login.microsoftonline.com/tenant-1/v2.0" }),
    ).toBeUndefined();
  });
});
