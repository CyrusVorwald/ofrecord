import { requireService } from "@ofrecord/ports/testing";
import { describe, expect, it } from "vitest";
import { oidcIdentity } from "./oidc.ts";

/**
 * The dev identity provider, end to end: drives Keycloak's login form without a browser. Runs when
 * `OIDC_ISSUER` is set; `docker compose up -d keycloak` provides it locally, and CI requires it.
 */
const issuer = requireService("OIDC_ISSUER");

describe.skipIf(!issuer)("keycloak sign-in", () => {
  const redirectUri = "http://localhost:3000/auth/callback";

  it("signs the dev approver in through the real login form", async () => {
    const id = oidcIdentity({
      issuer: issuer as string,
      clientId: process.env.OIDC_CLIENT_ID ?? "ofrecord-web",
      clientSecret: process.env.OFRECORD_SECRET_OIDC_CLIENT_SECRET ?? "ofrecord-dev-client-secret",
      clock: { now: () => new Date() },
      allowInsecureRequests: (issuer as string).startsWith("http:"),
    });
    const start = await id.beginSignIn({ redirectUri, loginHint: "approver" });

    const jar = new Map<string, string>();
    const remember = (response: Response) => {
      for (const cookie of response.headers.getSetCookie()) {
        const pair = cookie.split(";")[0] ?? "";
        const at = pair.indexOf("=");
        jar.set(pair.slice(0, at), pair.slice(at + 1));
      }
    };
    const cookies = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

    const page = await fetch(start.url, { redirect: "manual" });
    remember(page);
    expect(page.status).toBe(200);
    const html = await page.text();
    const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(html)?.[1];
    expect(action, "the Keycloak login form").toBeTruthy();
    const submit = await fetch((action as string).replace(/&amp;/g, "&"), {
      method: "POST",
      redirect: "manual",
      headers: { cookie: cookies(), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "approver", password: "password", credentialId: "" }),
    });
    expect(submit.status).toBe(302);
    const location = submit.headers.get("location") as string;
    expect(location.startsWith(redirectUri)).toBe(true);

    const claims = await id.completeSignIn({
      redirectUri,
      callbackUrl: new URL(location),
      ...start,
    });
    expect(claims.issuer).toBe(issuer);
    expect(claims.subject).toMatch(/^[0-9a-f-]{36}$/);
    expect(claims.email).toBe("approver@example.com");
    expect(claims.emailVerified).toBe(true);
    expect(claims.name).toBe("Ada Approver");

    const out = await id.signOutUrl({ postSignOutRedirectUri: "http://localhost:3000/" });
    expect(out).toContain("/protocol/openid-connect/logout");
  });

  it("refuses a wrong password at the provider", async () => {
    const id = oidcIdentity({
      issuer: issuer as string,
      clientId: process.env.OIDC_CLIENT_ID ?? "ofrecord-web",
      clientSecret: process.env.OFRECORD_SECRET_OIDC_CLIENT_SECRET ?? "ofrecord-dev-client-secret",
      clock: { now: () => new Date() },
      allowInsecureRequests: (issuer as string).startsWith("http:"),
    });
    const start = await id.beginSignIn({ redirectUri });
    const page = await fetch(start.url, { redirect: "manual" });
    const cookie = page.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const action = /<form[^>]*id="kc-form-login"[^>]*action="([^"]+)"/.exec(await page.text())?.[1];
    const submit = await fetch((action as string).replace(/&amp;/g, "&"), {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "approver", password: "wrong", credentialId: "" }),
    });
    // Keycloak re-renders the form rather than redirecting with a code.
    expect(submit.status).toBe(200);
    expect(await submit.text()).toContain("kc-form-login");
  });
});
