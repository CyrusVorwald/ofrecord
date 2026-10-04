import { createDb } from "@ofrecord/db";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { type Pending, SIGN_IN_COOKIE, safeReturnTo, seal } from "./auth.ts";
import { pagePolicy } from "./pages.ts";
import { loadProfile } from "./profile.ts";

const pageHeaderNames = [
  "cache-control",
  "x-content-type-options",
  "referrer-policy",
  "x-robots-tag",
  "content-security-policy",
];

/** The parts of sign-in that need no provider and no database. */
describe("sign-in flow", async () => {
  const profile = await loadProfile({ name: "dev", env: {} });
  const { app } = createApp({ profile, db: createDb(profile.databaseUrl).db });

  it("keeps return_to on this origin", () => {
    const at = (v: string | undefined) => safeReturnTo(v, "http://localhost:3000");
    expect(at("/cases?tab=open#top")).toBe("/cases?tab=open#top");
    expect(at(undefined)).toBe("/");
    expect(at("")).toBe("/");
    expect(at("//evil.example/x")).toBe("/");
    expect(at("/\\evil.example")).toBe("/");
    expect(at("/\\/evil.example")).toBe("/");
    expect(at("https://evil.example/x")).toBe("/");
    expect(at("cases")).toBe("/");
    expect(at("javascript:alert(1)")).toBe("/");
  });

  it("refuses a callback with a tampered or expired sign-in cookie, and names the organization on a bare sign-in", async () => {
    const tampered = await app.request("/auth/callback?code=x&state=y", {
      headers: { cookie: `${SIGN_IN_COOKIE}=not-sealed` },
    });
    expect(tampered.status).toBe(400);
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
    expect(new URL(none.headers.get("location") as string).searchParams.get("prompt")).toBeNull();
    const bare = await app.request("/auth/sign-in?organization=Not%20A%20Slug");
    expect(bare.status).toBe(400);
  });
});
