import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";
import { LOOPBACK_REDIRECT } from "./testing/mcp-client.ts";
import { undefinedClasses } from "./testing/page-classes.ts";

/**
 * The authorization endpoint before anything is trusted (docs/security.md, MCP clients; RFC 9700,
 * section 4.11.2; the MCP SDK's reference server's two phases): nothing is fetched on a sign-in's
 * say-so, nothing is sent to a redirect URI the Organization has not allowed, and a form post is
 * never redirected past the consent page's form-action.
 */
describe.skipIf(!hasDatabase())("the authorization endpoint", () => {
  let t: TestApp;
  let origin: string;
  let cookie: string;
  /** The one metadata document an administrator reads here; nothing at sign-in reads any. */
  const documentClient = "https://client.invalid/oauth/metadata.json";
  const documentRedirect = "https://client.invalid/cb";
  beforeAll(async () => {
    t = await testApp({
      fetchClientMetadata: async (url) => {
        if (url !== documentClient) throw new Error(`read ${url}`);
        return JSON.stringify({
          client_id: documentClient,
          client_name: "Document client",
          redirect_uris: [documentRedirect],
        });
      },
    });
    origin = new URL(t.profile.publicUrl).origin;
    cookie = await t.cookieFor("admin");
  });
  afterAll(() => t?.close());

  const register = async (name: string, redirect: string) => {
    const answered = await t.app.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: name, redirect_uris: [redirect] }),
    });
    return ((await answered.json()) as { client_id: string }).client_id;
  };
  const fieldsFor = (clientId: string, redirect: string): [string, string][] => [
    ["response_type", "code"],
    ["client_id", clientId],
    ["redirect_uri", redirect],
    ["code_challenge", "c".repeat(43)],
    ["code_challenge_method", "S256"],
    ["state", "s"],
  ];
  const get = (fields: [string, string][], headers: Record<string, string> = {}) =>
    t.app.request(`/oauth/authorize?${new URLSearchParams(fields)}`, { headers });
  const with_ = (fields: [string, string][], name: string, value: string): [string, string][] =>
    fields.map(([k, v]) => [k, k === name ? value : v]);

  it("never redirects to a client's address before the organization allows it, however the request is wrong", async () => {
    const evil = "https://evil.example/cb";
    const clientId = await register("Anyone can mint this", evil);
    const fields = with_(fieldsFor(clientId, evil), "response_type", "token");
    // Signed out: the way to sign in, on OfRecord's own origin.
    const signedOut = await get(fields);
    expect(signedOut.status).toBe(302);
    expect(signedOut.headers.get("location")).toMatch(/^\/auth\/sign-in\?/);
    // Signed in, the client not allowed: a page, with no link to the client's address.
    const page = await get(fields, { cookie });
    expect(page.status).toBe(403);
    const text = await page.text();
    expect(text).not.toContain("evil.example/cb");
    expect(text).toContain("Close this page to go back.");
  });

  it("links back to a client the organization has not allowed only on the person's own computer", async () => {
    const clientId = await register("Local and unlisted", LOOPBACK_REDIRECT);
    const page = await get(fieldsFor(clientId, LOOPBACK_REDIRECT), { cookie });
    expect(page.status).toBe(403);
    expect(await page.text()).toContain("http://127.0.0.1:43123/callback?error=access_denied");
    // HTTPS to a loopback name is no client on this computer by the service's rule (RFC 8252).
    const secured = "https://localhost/cb";
    const elsewhere = await register("Secured and unlisted", secured);
    const refused = await get(fieldsFor(elsewhere, secured), { cookie });
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain("localhost/cb");
  });

  it("answers a fault at the redirect URI once the organization allowed the client there", async () => {
    const redirect = "https://allowed.example/cb";
    const clientId = await register("Allowed elsewhere", redirect);
    await t.harness.run("allow-oauth-client", "admin", { client_id: clientId });
    for (const [field, value, error] of [
      ["response_type", "token", "unsupported_response_type"],
      ["code_challenge_method", "plain", "invalid_request"],
      // A challenge is an S256 hash, 43 base64url characters.
      ["code_challenge", "not a challenge", "invalid_request"],
    ] as const) {
      const answered = await get(with_(fieldsFor(clientId, redirect), field, value), { cookie });
      expect(answered.status, field).toBe(302);
      const to = new URL(answered.headers.get("location") as string);
      expect(`${to.origin}${to.pathname}`).toBe(redirect);
      expect(to.searchParams.get("error"), field).toBe(error);
      expect(to.searchParams.get("state")).toBe("s");
      expect(to.searchParams.get("iss")).toBe(origin);
    }
  });

  it("reads no metadata document at sign-in, and checks its redirect URI against the one the administrator allowed", async () => {
    // The address does not resolve: reading it at sign-in would fail before anything else.
    const clientId = documentClient;
    const allowedRedirect = documentRedirect;
    const signedOut = await get(fieldsFor(clientId, allowedRedirect));
    expect(signedOut.headers.get("location")).toMatch(/^\/auth\/sign-in\?/);
    const notAllowed = await get(fieldsFor(clientId, allowedRedirect), { cookie });
    expect(notAllowed.status).toBe(403);
    expect(await notAllowed.text()).toContain("client.invalid");
    // An administrator allows it, which reads the document once and keeps its redirect URIs.
    await t.harness.run("allow-oauth-client", "admin", { client_id: clientId });
    const consent = await get(fieldsFor(clientId, allowedRedirect), { cookie });
    expect(consent.status).toBe(200);
    expect(await consent.text()).toContain("Connect Document client to OfRecord");
    const elsewhere = await get(fieldsFor(clientId, "https://client.invalid/other"), { cookie });
    expect(elsewhere.status).toBe(400);
  });

  it("draws the consent and refusal pages only with classes the pages' stylesheet defines", async () => {
    // A second organization, so the consent page draws its chooser too.
    const { createHarness } = await import("@ofrecord/service/testing");
    const other = await createHarness({ publicUrl: t.profile.publicUrl });
    const consentId = await register("Styled", LOOPBACK_REDIRECT);
    await t.harness.run("allow-oauth-client", "admin", { client_id: consentId });
    const unlisted = await register("Unstyled", LOOPBACK_REDIRECT);
    for (const id of [consentId, unlisted]) {
      const page = await (await get(fieldsFor(id, LOOPBACK_REDIRECT), { cookie })).text();
      expect(undefinedClasses(page), id).toEqual([]);
      if (id === consentId) expect(page).toContain("Or connect it to another organization.");
    }
    await other.close();
  });

  it("refuses a request that names a parameter twice, on a page", async () => {
    const clientId = await register("Twice", LOOPBACK_REDIRECT);
    const answered = await get([...fieldsFor(clientId, LOOPBACK_REDIRECT), ["state", "again"]], {
      cookie,
    });
    expect(answered.status).toBe(400);
  });

  it("lets the browser follow every answer to the consent form's post under the page's own form-action", async () => {
    const { createHarness } = await import("@ofrecord/service/testing");
    const other = await createHarness({ publicUrl: t.profile.publicUrl });
    try {
      const clientId = await register("Chooser", LOOPBACK_REDIRECT);
      await t.harness.run("allow-oauth-client", "admin", { client_id: clientId });
      const fields = fieldsFor(clientId, LOOPBACK_REDIRECT);
      const page = await get(fields, { cookie });
      const formAction = (page.headers.get("content-security-policy") ?? "")
        .split(";")
        .map((d) => d.trim())
        .find((d) => d.startsWith("form-action"));
      const allowed = (formAction ?? "").split(/\s+/).slice(1);
      const permits = (url: string) => {
        const target = new URL(url, origin).origin;
        return allowed.includes(target) || (allowed.includes("'self'") && target === origin);
      };
      const follow = async (posted: Response) => {
        let hop = posted;
        for (let i = 0; i < 4 && hop.status === 302; i++) {
          const location = hop.headers.get("location") as string;
          expect(permits(location), `form-action blocks ${location}`).toBe(true);
          if (new URL(location, origin).origin !== origin) break;
          hop = await t.app.request(location, { headers: { cookie } });
        }
        return hop;
      };
      // Another organization named in a post, as a stale page or a forged form would: the page again.
      const stale = await follow(
        await t.postForm(
          "/oauth/authorize",
          [...fields, ["organization", other.slug], ["decision", "allow"]],
          { cookie },
        ),
      );
      expect(stale.status).toBe(200);
      // Signed out before choosing: a page with the way to sign in, never a redirect to it.
      const signedOut = await t.postForm("/oauth/authorize", [...fields, ["decision", "allow"]]);
      expect(signedOut.status).toBe(401);
      expect(await signedOut.text()).toContain('href="/auth/sign-in?return_to=');
      // Connecting and cancelling go back to the client, which the policy names.
      const ours = (await t.harness.run("whoami", "admin", {})) as {
        organization: { slug: string };
      };
      for (const decision of ["allow", "deny"]) {
        const answered = await t.postForm(
          "/oauth/authorize",
          [...fields, ["organization", ours.organization.slug], ["decision", decision]],
          { cookie },
        );
        expect(answered.status).toBe(302);
        await follow(answered);
      }
    } finally {
      await other.close();
    }
  });

  it("revokes a token only for the client that names itself and was issued it (RFC 7009, section 2.1)", async () => {
    const revoke = (fields: Record<string, string>) =>
      t.app.request("/oauth/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
      });
    const clientId = await register("Revoker", LOOPBACK_REDIRECT);
    // A client that does not name itself, or names one OfRecord does not know, is refused.
    expect((await revoke({ token: "x" })).status).toBe(400);
    expect(await (await revoke({ token: "x", client_id: "nobody" })).json()).toMatchObject({
      error: "invalid_client",
    });
    // Any token, known or not, is answered the same.
    expect((await revoke({ token: "not-a-token", client_id: clientId })).status).toBe(200);
  });

  it("answers a Basic credential that does not decode as an unknown client, not a failure", async () => {
    const answered = await t.app.request("/oauth/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from("%zz:secret").toString("base64")}`,
      },
      body: "grant_type=client_credentials",
    });
    expect(answered.status).toBe(401);
    expect(await answered.json()).toMatchObject({ error: "invalid_client" });
  });
});
