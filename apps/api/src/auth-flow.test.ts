import { createDb } from "@ofrecord/db";
import { databaseUrl, testPoolLimits } from "@ofrecord/db/testing";
import { PortError } from "@ofrecord/ports";
import { SESSION_TTL_SECONDS, ServiceError } from "@ofrecord/service";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { type Pending, SIGN_IN_COOKIE, safeReturnTo, seal } from "./auth.ts";
import { pagePolicy } from "./pages.ts";
import { loadDevProfile } from "./testing/app.ts";

const pageHeaderNames = [
  "cache-control",
  "x-content-type-options",
  "referrer-policy",
  "x-robots-tag",
  "content-security-policy",
];

/** The parts of sign-in that need no provider and no database. */
describe("sign-in flow", async () => {
  const profile = await loadDevProfile();
  // The file's own database, though nothing here should query it.
  const { db, pool } = createDb(databaseUrl() ?? profile.databaseUrl, testPoolLimits);
  afterAll(() => pool.end());
  const { app, service } = createApp({ profile, db });

  it("keeps return_to on this origin", () => {
    const at = (v: string | undefined) => safeReturnTo(v, "http://localhost:3000");
    expect(at("/cases?tab=open#top")).toBe("/cases?tab=open#top");
    expect(at(undefined)).toBe("/");
    expect(at("")).toBe("/");
    expect(at("//evil.example/x")).toBe("/");
    expect(at("/\\evil.example")).toBe("/");
    expect(at("/\\/evil.example")).toBe("/");
    expect(at("/.//evil.example")).toBe("/");
    expect(at("/a/..//evil.example")).toBe("/");
    expect(at("/%2e//evil.example")).toBe("/");
    expect(at("https://evil.example/x")).toBe("/");
    expect(at("cases")).toBe("/");
    expect(at("javascript:alert(1)")).toBe("/");
    // Too long to keep in the sign-in cookie: the path alone, or home.
    expect(at(`/oauth/authorize?state=${"s".repeat(3000)}`)).toBe("/oauth/authorize");
    expect(at(`/${"a".repeat(2100)}`)).toBe("/");
  });

  it("keeps the sign-in cookie under the size a browser keeps, however long return_to is", async () => {
    const begun = { url: "https://idp.test/auth", state: "s", nonce: "n", codeVerifier: "v" };
    vi.spyOn(profile.ports.identity, "beginSignIn").mockResolvedValueOnce(begun);
    const long = encodeURIComponent(`/oauth/authorize?state=${"s".repeat(3000)}`);
    const started = await app.request(`/auth/sign-in?organization=example&return_to=${long}`);
    expect(new TextEncoder().encode(started.headers.get("set-cookie") ?? "").length).toBeLessThan(
      4096,
    );
  });

  it("refuses a callback with a tampered or expired sign-in cookie, and names the organization on a bare sign-in", async () => {
    const begun = { url: "https://idp.test/auth", state: "s", nonce: "n", codeVerifier: "v" };
    const beginSignIn = vi.spyOn(profile.ports.identity, "beginSignIn").mockResolvedValue(begun);
    const tampered = await app.request("/auth/callback?code=x&state=y", {
      headers: { cookie: `${SIGN_IN_COOKIE}=not-sealed` },
    });
    expect(tampered.status).toBe(400);
    expect(tampered.headers.get("set-cookie")).toMatch(
      new RegExp(`^${SIGN_IN_COOKIE}=;.*Max-Age=0`, "i"),
    );
    expect(await tampered.text()).toContain("Sign-in did not complete");
    // A sign-in failure page is sent with every header the emailed pages carry.
    expect(Object.fromEntries(pageHeaderNames.map((n) => [n, tampered.headers.get(n)]))).toEqual({
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      "x-robots-tag": "noindex",
      "content-security-policy": pagePolicy,
    });
    const stale: Pending = {
      state: "s",
      nonce: "n",
      codeVerifier: "v",
      organization: "example",
      returnTo: "/",
      startedAt: Date.now() - 11 * 60_000,
    };
    const expired = await app.request("/auth/callback?code=x&state=s", {
      headers: { cookie: `${SIGN_IN_COOKIE}=${await seal(profile.ports, stale)}` },
    });
    expect(expired.status).toBe(400);
    const expiredPage = await expired.text();
    expect(expiredPage).toContain("Try signing in again");
    // No provider session is shown to be at fault, so the retry is a plain one.
    expect(expiredPage).not.toContain("prompt=");
    // Only `login` passes on to the provider; any other value is dropped.
    const none = await app.request("/auth/sign-in?organization=example&prompt=none");
    expect(none.status).toBe(302);
    expect(beginSignIn).toHaveBeenCalledOnce();
    expect(beginSignIn.mock.calls[0]?.[0]).not.toHaveProperty("prompt");
    const bare = await app.request("/auth/sign-in?organization=Not%20A%20Slug");
    expect(bare.status).toBe(400);
    // With an organization to fall back to, an empty one falls back, and a malformed one is
    // named as such and offers a way on.
    const single = createApp({
      profile: { ...profile, defaultOrganizationSlug: "example" },
      db,
    }).app;
    const malformed = await single.request("/auth/sign-in?organization=BAD_slug");
    expect(malformed.status).toBe(400);
    const malformedPage = await malformed.text();
    expect(malformedPage).toContain("That is not an organization&#39;s name.");
    expect(malformedPage).toContain('href="/auth/sign-in"');
    const empty = await single.request("/auth/sign-in?organization=");
    expect(empty.status).toBe(302);
  });

  it("names its cookies __Host- on path / on an HTTPS deployment, and reads no bare one there", async () => {
    const https = createApp({ profile: { ...profile, publicUrl: "https://ofrecord.example" }, db });
    const { identity } = profile.ports;
    const begun = { url: "https://idp.test/auth", state: "s", nonce: "n", codeVerifier: "v" };
    vi.spyOn(identity, "beginSignIn").mockResolvedValue(begun);
    const started = await https.app.request("/auth/sign-in?organization=example");
    const signInCookie = started.headers.get("set-cookie") ?? "";
    expect(signInCookie).toMatch(
      /^__Host-ofrecord_signin=[\w-]+; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    // The callback takes the sign-in cookie back and sets the session's.
    const claims = { issuer: "https://idp.test", subject: "s", idToken: "t" };
    vi.spyOn(identity, "completeSignIn").mockResolvedValueOnce(claims);
    vi.spyOn(https.service, "signIn").mockResolvedValueOnce({} as never);
    vi.spyOn(https.service.sessions, "create").mockResolvedValueOnce({ token: "tok" } as never);
    const back = await https.app.request("/auth/callback?code=x&state=s", {
      headers: { cookie: signInCookie.split(";")[0] as string },
    });
    expect(back.status).toBe(302);
    expect(back.headers.getSetCookie()).toEqual([
      "__Host-ofrecord_signin=; Max-Age=0; Path=/; Secure",
      `__Host-ofrecord_session=tok; Max-Age=${SESSION_TTL_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Lax`,
    ]);
    // The session is read under its prefixed name only: a bare one, which any subdomain or a
    // plain-HTTP answer could have set, names no one.
    const resolve = vi.spyOn(https.service.sessions, "resolve").mockResolvedValue(null);
    const signOut = (cookie: string) =>
      https.app.request("/auth/sign-out", {
        method: "POST",
        headers: { cookie, origin: "https://ofrecord.example" },
      });
    await signOut("ofrecord_session=tok");
    expect(resolve).not.toHaveBeenCalled();
    const out = await signOut("__Host-ofrecord_session=tok");
    expect(resolve).toHaveBeenCalledWith("tok");
    // Sign-out deletes the web app's session cookie and the Teams tab's partitioned one, which a
    // browser deletes only by the same attributes, in its partition (CHIPS).
    expect(out.headers.getSetCookie()).toEqual([
      "__Host-ofrecord_session=; Max-Age=0; Path=/; Secure",
      "__Host-ofrecord_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=None; Partitioned",
    ]);
    vi.restoreAllMocks();
  });

  it("deletes the Teams tab's partitioned session cookie at sign-out on plain HTTP too", async () => {
    const out = await app.request("/auth/sign-out", {
      method: "POST",
      headers: { cookie: "ofrecord_session=tok", origin: new URL(profile.publicUrl).origin },
    });
    expect(out.headers.getSetCookie()).toEqual([
      "ofrecord_session=; Max-Age=0; Path=/",
      "ofrecord_session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=None; Partitioned",
    ]);
  });

  it("asks the identity provider to end the session it signed in, naming the ID token the session kept", async () => {
    const { identity } = profile.ports;
    vi.spyOn(service.sessions, "resolve").mockResolvedValueOnce({
      id: "session-1",
      session: {},
      actor: {},
    } as never);
    vi.spyOn(service.sessions, "revoke").mockResolvedValueOnce({ idToken: "h.p.s" } as never);
    const signOutUrl = vi
      .spyOn(identity, "signOutUrl")
      .mockResolvedValueOnce("https://idp.test/logout?id_token_hint=h.p.s");
    const out = await app.request("/auth/sign-out", {
      method: "POST",
      headers: { cookie: "ofrecord_session=tok", origin: new URL(profile.publicUrl).origin },
    });
    expect(signOutUrl).toHaveBeenCalledWith({
      postSignOutRedirectUri: `${new URL(profile.publicUrl).origin}/auth/signed-out`,
      idTokenHint: "h.p.s",
    });
    expect([out.status, out.headers.get("location")]).toEqual([
      303,
      "https://idp.test/logout?id_token_hint=h.p.s",
    ]);
    vi.restoreAllMocks();
  });

  it("keeps the bare names on a plain-HTTP development deployment, the sign-in cookie on path /", async () => {
    const begun = { url: "https://idp.test/auth", state: "s", nonce: "n", codeVerifier: "v" };
    vi.spyOn(profile.ports.identity, "beginSignIn").mockResolvedValueOnce(begun);
    const started = await app.request("/auth/sign-in?organization=example");
    expect(started.headers.get("set-cookie")).toMatch(
      /^ofrecord_signin=[\w-]+; Max-Age=600; Path=\/; HttpOnly; SameSite=Lax$/,
    );
  });

  it("answers a page when the identity provider or a service is away (503) or fails (500), recording no refusal", async () => {
    const away = () => new PortError("unavailable", "The identity provider could not be reached.");
    const { identity } = profile.ports;
    vi.spyOn(identity, "beginSignIn").mockRejectedValueOnce(away());
    vi.spyOn(identity, "completeSignIn").mockRejectedValueOnce(away());
    const recorded = vi.spyOn(service.sessions, "recordFailure");
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const start = await app.request("/auth/sign-in?organization=example");
    expect(start.status).toBe(503);
    expect(await start.text()).toContain("The identity provider could not be reached.");
    const pending: Pending = {
      state: "s",
      nonce: "n",
      codeVerifier: "v",
      organization: "example",
      returnTo: "/",
      startedAt: Date.now(),
    };
    const callback = await app.request("/auth/callback?code=x&state=s", {
      headers: { cookie: `${SIGN_IN_COOKIE}=${await seal(profile.ports, pending)}` },
    });
    expect(callback.status).toBe(503);
    expect(await callback.text()).toContain("Sign-in is unavailable");
    // Nothing was refused, so nothing is audited; the log says the provider was away.
    expect(recorded).not.toHaveBeenCalled();
    expect(warned).toHaveBeenCalledWith(
      expect.stringMatching(/ sign_in\.unavailable: unavailable$/),
    );
    // Past the provider, a service that is away or fails has refused no one either.
    const claims = { issuer: "https://idp.test", subject: "s", idToken: "t" };
    vi.spyOn(identity, "completeSignIn").mockResolvedValue(claims);
    vi.spyOn(service, "signIn")
      .mockRejectedValueOnce(new ServiceError("unavailable", "The database is away."))
      .mockRejectedValueOnce(new Error("A bug."));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [status, says] of [
      [503, "The database is away."],
      [500, "Something went wrong. Try again later."],
    ] as const) {
      const failed = await app.request("/auth/callback?code=x&state=s", {
        headers: { cookie: `${SIGN_IN_COOKIE}=${await seal(profile.ports, pending)}` },
      });
      expect(failed.status).toBe(status);
      expect(failed.headers.get("content-type")).toMatch(/^text\/html/);
      expect(await failed.text()).toContain(says);
    }
    expect(recorded).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledTimes(1);
  });
});
