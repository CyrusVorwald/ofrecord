import { uuidv7 } from "@ofrecord/db/ids";
import type { IdentityClaims } from "@ofrecord/ports";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { SIGN_IN_COOKIE } from "./auth.ts";
import { pagePolicy } from "./pages.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/** The value a response sets for `name`, or undefined. */
const cookieOf = (response: Response, name: string) =>
  response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0] as string)
    .find((c) => c.startsWith(`${name}=`) && c.length > name.length + 1);

/**
 * Self-serve sign-up through the API (wave 7, OWN-2; docs/security.md, Self-serve sign-up): the
 * provider's sign-in first, its verified claims sealed for the form, then the form, which makes
 * the organization and signs its administrator in. The provider is the profile's identity port,
 * its two calls stood in for, as auth-flow.test.ts does.
 */
describe.skipIf(!hasDatabase())("self-serve sign-up", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await t.close();
  });

  const origin = () => new URL(t.profile.publicUrl).origin;
  const person = (more: Partial<IdentityClaims> = {}): IdentityClaims => {
    const subject = uuidv7();
    return {
      issuer: "https://idp.test",
      subject,
      email: `ana-${subject.slice(-12)}@ferncliff.org`,
      emailVerified: true,
      name: "Ana Ruiz",
      idToken: "id-token",
      ...more,
    };
  };

  /** Starts a sign-up and comes back from the provider as `claims`: the sign-up cookie. */
  async function verified(claims: IdentityClaims): Promise<string> {
    const { identity } = t.profile.ports;
    vi.spyOn(identity, "beginSignIn").mockResolvedValueOnce({
      url: "http://idp.test/authorize",
      state: "s",
      nonce: "n",
      codeVerifier: "v",
    });
    const start = await t.app.request("/auth/sign-up");
    expect(start.status).toBe(302);
    expect(start.headers.get("location")).toBe("http://idp.test/authorize");
    const pending = cookieOf(start, SIGN_IN_COOKIE) as string;
    vi.spyOn(identity, "completeSignIn").mockResolvedValueOnce(claims);
    const back = await t.app.request("/auth/callback?code=c&state=s", {
      headers: { cookie: pending },
    });
    // The verified address goes on to the form, with no session and nothing made yet.
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/auth/sign-up");
    expect(cookieOf(back, "ofrecord_session")).toBeUndefined();
    return cookieOf(back, "ofrecord_signup") as string;
  }

  const post = (cookie: string, fields: [string, string][], from = origin()) =>
    t.app.request("/auth/sign-up", {
      method: "POST",
      headers: {
        origin: from,
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(fields).toString(),
    });

  it("asks the provider, shows the form, answers every problem at once, then makes the organization and signs in", async () => {
    const claims = person();
    const cookie = await verified(claims);
    const form = await t.app.request("/auth/sign-up", { headers: { cookie } });
    expect(form.status).toBe(200);
    expect(form.headers.get("content-security-policy")).toBe(pagePolicy);
    expect(form.headers.get("cache-control")).toBe("no-store");
    const page = await form.text();
    expect(page).toContain("Create your organization");
    expect(page).toContain(`Signed in as ${claims.email}.`);
    expect(page).toContain('value="Ana Ruiz"');
    expect(page).not.toContain("<script");

    const refused = await post(cookie, [
      ["organization_name", " "],
      ["display_name", ""],
    ]);
    expect(refused.status).toBe(422);
    const problems = await refused.text();
    expect(problems).toContain("Enter a name for the organization.");
    expect(problems).toContain("Enter a name for yourself.");
    expect(problems).toContain('aria-invalid="true"');

    const name = `Ferncliff ${claims.subject.slice(-8)}`;
    const made = await post(cookie, [
      ["organization_name", name],
      ["display_name", "Ana Ruiz"],
    ]);
    expect(made.status).toBe(303);
    expect(made.headers.get("location")).toBe("/");
    expect(made.headers.getSetCookie().join("\n")).toMatch(/ofrecord_signup=;.*Max-Age=0/i);
    const session = cookieOf(made, "ofrecord_session") as string;
    const me = await t.app.request("/api/v1/whoami", { headers: { cookie: session } });
    expect(me.status).toBe(200);
    const whoami = (await me.json()) as {
      organization: { name: string; slug: string };
      actor: { display_name: string };
    };
    expect(whoami.organization).toMatchObject({
      name,
      slug: `ferncliff-${claims.subject.slice(-8)}`,
    });
    expect(whoami.actor.display_name).toBe("Ana Ruiz");

    // Signed up, the form lists the organization the identity is now in.
    const again = await t.app.request("/auth/sign-up", { headers: { cookie } });
    expect(await again.text()).toContain(`?organization=${whoami.organization.slug}`);
  });

  it("refuses a government, a throwaway, or an unverified address, making nothing", async () => {
    for (const [claims, title] of [
      [person({ email: "ops@county.gov" }), "Government organizations are set up with you"],
      [person({ email: "x@mailinator.com" }), "Use your work email"],
      [person({ emailVerified: false }), "Confirm your email address first"],
    ] as const) {
      const cookie = await verified(claims);
      const shown = await t.app.request("/auth/sign-up", { headers: { cookie } });
      expect(shown.status).toBe(403);
      expect(await shown.text()).toContain(title);
      const posted = await post(cookie, [
        ["organization_name", "Anything"],
        ["display_name", "Ops"],
      ]);
      expect(posted.status).toBe(403);
      expect(await t.harness.service.signUp.organizationsOf(claims)).toEqual([]);
    }
  });

  it("limits the organizations one identity makes, and says so", async () => {
    const claims = person();
    const cookie = await verified(claims);
    const suffix = claims.subject.slice(-8);
    for (const n of [1, 2, 3]) {
      const made = await post(cookie, [
        ["organization_name", `Limit ${suffix} ${n}`],
        ["display_name", "Ana"],
      ]);
      expect(made.status).toBe(303);
    }
    const limited = await post(cookie, [
      ["organization_name", `Limit ${suffix} 4`],
      ["display_name", "Ana"],
    ]);
    expect(limited.status).toBe(429);
    expect(await limited.text()).toContain("Too many organizations were made from here");
  });

  it("refuses a post from another origin, and one without a sign-up in progress", async () => {
    const cookie = await verified(person());
    const forged = await post(cookie, [["organization_name", "Forged"]], "https://evil.example");
    expect(forged.status).toBe(403);
    const none = await post("", [["organization_name", "Nobody"]]);
    expect(none.status).toBe(400);
    expect(await none.text()).toContain("Sign-up did not complete");
    const stale = await post("ofrecord_signup=not-sealed", [["organization_name", "Stale"]]);
    expect(stale.status).toBe(400);
  });

  it("is not offered where the profile does not offer it", async () => {
    const closed = createApp({
      profile: { ...t.profile, signUp: { ...t.profile.signUp, offered: false } },
      db: t.harness.db,
    });
    const page = await closed.app.request("/auth/sign-up");
    expect(page.status).toBe(404);
    expect(await page.text()).toContain("Sign-up is not offered here");
    await closed.close();
  });
});
