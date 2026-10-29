import { requireService } from "@ofrecord/ports/testing";
import "@testing-library/jest-dom/vitest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SIGN_IN_COOKIE } from "./auth.ts";
import { SESSION_COOKIE } from "./caller.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";
import { screenOf } from "./testing/dom.ts";

const issuer = requireService("OIDC_ISSUER");

/** Cookies as a browser would carry them between requests. */
function jar() {
  const cookies = new Map<string, string>();
  return {
    remember(response: Response) {
      for (const cookie of response.headers.getSetCookie()) {
        const pair = cookie.split(";")[0] ?? "";
        const at = pair.indexOf("=");
        const value = pair.slice(at + 1);
        if (value === "" || /max-age=0/i.test(cookie)) cookies.delete(pair.slice(0, at));
        else cookies.set(pair.slice(0, at), value);
      }
    },
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    has: (name: string) => cookies.has(name),
  };
}

/**
 * Keycloak's login form, driven without a browser as the adapter's own test does. Returns where the
 * provider sends the browser back, and the provider's own cookies.
 */
async function login(providerUrl: string, username: string) {
  const provider = jar();
  const page = await fetch(providerUrl, { redirect: "manual" });
  provider.remember(page);
  const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(await page.text())?.[1];
  expect(action, "the Keycloak login form").toBeTruthy();
  const submit = await fetch((action as string).replace(/&amp;/g, "&"), {
    method: "POST",
    redirect: "manual",
    headers: { cookie: provider.header(), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username, password: "password", credentialId: "" }),
  });
  expect(submit.status).toBe(302);
  const callback = new URL(submit.headers.get("location") as string);
  expect(callback.pathname).toBe("/auth/callback");
  return { callback, provider };
}

describe.skipIf(!hasDatabase() || !issuer)("sign-in through the identity provider", () => {
  let t: TestApp;
  let slug: string;
  beforeAll(async () => {
    t = await testApp();
    // A second Organization whose Admin is invited by the address the dev realm's approver carries.
    slug = `kc-${t.harness.slug}`;
    await t.harness.service.createOrganization({
      name: "Keycloak org",
      slug,
      project: { name: "Purchasing", slug: "purchasing" },
      admin: { email: "approver@example.com", displayName: "Ada Approver" },
    });
  });
  afterAll(async () => {
    await t.close();
  });

  it("signs a member in through the real login form, serves the API on the cookie, and signs out with the provider hint", async () => {
    const browser = jar();
    const start = await t.app.request(`/auth/sign-in?organization=${slug}&return_to=/cases`);
    browser.remember(start);
    expect(start.status).toBe(302);
    expect(browser.has(SIGN_IN_COOKIE)).toBe(true);
    const signInCookie =
      start.headers.getSetCookie().find((c) => c.startsWith(SIGN_IN_COOKIE)) ?? "";
    expect(signInCookie).toMatch(/HttpOnly/i);
    expect(signInCookie).toMatch(/SameSite=Lax/i);
    expect(signInCookie).toMatch(/Path=\/(;|$)/i);
    expect(signInCookie).toMatch(/Max-Age=600/i);
    const providerUrl = start.headers.get("location") as string;
    expect(providerUrl.startsWith(issuer as string)).toBe(true);

    const { callback } = await login(providerUrl, "approver");

    const back = await t.app.request(`${callback.pathname}${callback.search}`, {
      headers: { cookie: browser.header() },
    });
    browser.remember(back);
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).toBe("/cases");
    expect(browser.has(SESSION_COOKIE)).toBe(true);
    expect(browser.has(SIGN_IN_COOKIE)).toBe(false);
    const sessionCookie =
      back.headers.getSetCookie().find((c) => c.startsWith(SESSION_COOKIE)) ?? "";
    expect(sessionCookie).toMatch(/HttpOnly/i);
    expect(sessionCookie).toMatch(/SameSite=Lax/i);
    expect(sessionCookie).toMatch(/Path=\/(;|$)/i);
    expect(sessionCookie).toMatch(/Max-Age=43200/i);
    // The dev profile serves plain HTTP; Secure follows the public URL's scheme.
    expect(sessionCookie).not.toMatch(/Secure/i);

    const me = await t.app.request("/api/v1/whoami", { headers: { cookie: browser.header() } });
    expect(me.status).toBe(200);
    const body = (await me.json()) as {
      member: { email: string };
      organization: { slug: string };
      permissions: { organization: string[] };
    };
    expect(body.member.email).toBe("approver@example.com");
    expect(body.organization.slug).toBe(slug);
    expect(body.permissions.organization).toContain("org.manage");

    const out = await t.postForm("/auth/sign-out", [], { cookie: browser.header() });
    browser.remember(out);
    expect(out.status).toBe(303);
    const logout = new URL(out.headers.get("location") as string);
    expect(logout.pathname).toContain("/protocol/openid-connect/logout");
    expect(logout.searchParams.get("id_token_hint")?.split(".")).toHaveLength(3);
    // The provider returns to a page that says the person signed out, with the way back in.
    expect(new URL(logout.searchParams.get("post_logout_redirect_uri") ?? "").pathname).toBe(
      "/auth/signed-out",
    );
    const said = await t.app.request("/auth/signed-out");
    expect(said.status).toBe(200);
    const text = await said.text();
    expect(text).toContain("You have signed out");
    expect(text).toContain('href="/"');
    expect(browser.has(SESSION_COOKIE)).toBe(false);
    const gone = await t.app.request("/api/v1/whoami", { headers: { cookie: browser.header() } });
    expect(gone.status).toBe(401);
  });

  it("refuses a callback with no sign-in in progress, and records a sign-in no member matches", async () => {
    const stray = await t.app.request("/auth/callback?code=x&state=y");
    expect(stray.status).toBe(400);
    const strayPage = await stray.text();
    expect(strayPage).toContain("Sign-in did not complete");
    // Nothing names the Organization this sign-in was for.
    expect(strayPage).not.toContain("<header");

    // The harness's own Organization has approver@example.com active under another issuer, so the
    // provider's claims match no Member there.
    const browser = jar();
    const start = await t.app.request(`/auth/sign-in?organization=${t.harness.slug}`);
    browser.remember(start);
    expect(new URL(start.headers.get("location") as string).searchParams.get("prompt")).toBeNull();
    const { callback, provider } = await login(
      start.headers.get("location") as string,
      "requester",
    );
    const back = await t.app.request(`${callback.pathname}${callback.search}`, {
      headers: { cookie: browser.header() },
    });
    expect(back.status).toBe(404);
    const failed = await back.text();
    expect(failed).toContain("Try signing in again");
    // The provider's own session made this sign-in, so the retry asks it for credentials again.
    const retry = /<a href="([^"]+)"[^>]*>Try signing in again/
      .exec(failed)?.[1]
      ?.replace(/&amp;/g, "&");
    expect(retry).toContain("prompt=login");
    const again = await t.app.request(retry as string);
    expect(again.status).toBe(302);
    expect(new URL(again.headers.get("location") as string).searchParams.get("prompt")).toBe(
      "login",
    );
    // The provider, which holds a session for this browser, shows its form instead of signing on.
    const asked = await fetch(again.headers.get("location") as string, {
      redirect: "manual",
      headers: { cookie: provider.header() },
    });
    expect(asked.status).toBe(200);
    expect(await asked.text()).toContain('id="kc-form-login"');
    // The sign-in named its Organization, so the page's header does too (T:T-9).
    expect(screenOf(failed).getByRole("banner")).toHaveTextContent(`Org ${t.harness.slug}`);
    type Audits = { items: { id: string; occurred_at: string }[] };
    const audits = await t.harness.run<Audits>("list-audit-events", "admin", {
      kind: "sign_in.failed",
    });
    const recorded = audits.items[0];
    if (!recorded) throw new Error("No sign-in was recorded as failed.");
    // `from` is inclusive and `until` exclusive on `occurred_at` (docs/api-surface.md).
    const bounded = async (bound: "from" | "until") =>
      (
        await t.harness.run<Audits>("list-audit-events", "admin", {
          kind: "sign_in.failed",
          [bound]: recorded.occurred_at,
        })
      ).items.map((e) => e.id);
    expect(await bounded("from")).toContain(recorded.id);
    expect(await bounded("until")).not.toContain(recorded.id);
  });
});
