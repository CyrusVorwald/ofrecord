import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * An App's own credential over REST (ADR 0014, section 1; docs/security.md, App credentials): the
 * client credentials grant at `/oauth/token`, by secret, by Basic, or by an assertion it signs, and
 * the bearer token on `/api/v1`, its calls made as the App Actor on `app:<slug>` at the
 * Installation's pinned API version.
 */
describe.skipIf(!hasDatabase())("an App's credential", () => {
  let t: TestApp;
  let installed: { id: string; client_id: string; client_secret: string; channel: string };
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as Record<string, string>;
  beforeAll(async () => {
    t = await testApp();
    await t.harness.installPurchaseRequest();
    const answer = await t.app.request("/api/v1/installations", {
      method: "POST",
      headers: await t.headersFor("admin"),
      body: JSON.stringify({
        manifest: {
          slug: "ledger",
          name: "Ledger",
          api_version: "2026-10-11",
          scopes: [{ operation: "list-cases", purpose: "Match purchases to the ledger." }],
          public_key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y },
        },
        project_ids: [t.harness.organization.projectId],
      }),
    });
    expect(answer.status).toBe(201);
    installed = (await answer.json()) as typeof installed;
  });
  afterAll(async () => {
    await t?.close();
  });

  const token = (body: Record<string, string>, headers: Record<string, string> = {}) =>
    t.app.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams({ grant_type: "client_credentials", ...body }).toString(),
    });

  it("advertises the client credentials grant and how a client proves itself", async () => {
    const metadata = (await (
      await t.app.request("/.well-known/oauth-authorization-server")
    ).json()) as Record<string, string[]>;
    expect(metadata.grant_types_supported).toContain("client_credentials");
    expect(metadata.token_endpoint_auth_methods_supported).toEqual(
      expect.arrayContaining(["client_secret_basic", "client_secret_post", "private_key_jwt"]),
    );
  });

  it("issues a token for its secret, in the body or as Basic, and none for a wrong one", async () => {
    const posted = await token({
      client_id: installed.client_id,
      client_secret: installed.client_secret,
    });
    expect(posted.status).toBe(200);
    expect(posted.headers.get("cache-control")).toBe("no-store");
    const body = (await posted.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ token_type: "Bearer", expires_in: 3600, scope: "list-cases" });
    const basic = Buffer.from(`${installed.client_id}:${installed.client_secret}`).toString(
      "base64",
    );
    expect((await token({}, { authorization: `Basic ${basic}` })).status).toBe(200);
    const wrong = await token({ client_id: installed.client_id, client_secret: "appsecret_no" });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toEqual({
      error: "invalid_client",
      error_description: "The client secret is not this app's.",
    });
  });

  /** A client assertion the App signs with its own key, for `aud` (RFC 7523, section 3). */
  const assertion = (aud: string) => {
    const now = Math.floor(Date.now() / 1000);
    const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
    const signing = `${part({ alg: "ES256" })}.${part({
      iss: installed.client_id,
      sub: installed.client_id,
      aud,
      iat: now,
      exp: now + 300,
      jti: randomUUID(),
    })}`;
    const signature = createSign("sha256")
      .update(signing)
      .sign({ key: privateKey, dsaEncoding: "ieee-p1363" })
      .toString("base64url");
    return {
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      client_assertion: `${signing}.${signature}`,
    };
  };

  it("issues a token for an assertion signed with its own key, naming the token endpoint", async () => {
    const issuer = new URL(t.profile.publicUrl).origin;
    const answer = await token(assertion(`${issuer}/oauth/token`));
    expect(answer.status).toBe(200);
  });

  it("revokes its own token by every method the metadata lists for revocation (RFC 8414, RFC 7009)", async () => {
    const issuer = new URL(t.profile.publicUrl).origin;
    const metadata = (await (
      await t.app.request("/.well-known/oauth-authorization-server")
    ).json()) as Record<string, string[]>;
    // Revocation takes what the token endpoint takes: `none` for a public MCP client, and the
    // three ways an installed App proves itself.
    expect(metadata.revocation_endpoint_auth_methods_supported).toEqual(
      metadata.token_endpoint_auth_methods_supported,
    );
    expect(metadata.revocation_endpoint_auth_signing_alg_values_supported).toEqual(
      metadata.token_endpoint_auth_signing_alg_values_supported,
    );
    const basic = Buffer.from(`${installed.client_id}:${installed.client_secret}`).toString(
      "base64",
    );
    const proofs: Record<
      string,
      { body: Record<string, string>; headers?: Record<string, string> }
    > = {
      client_secret_post: {
        body: { client_id: installed.client_id, client_secret: installed.client_secret },
      },
      client_secret_basic: { body: {}, headers: { authorization: `Basic ${basic}` } },
      private_key_jwt: { body: assertion(`${issuer}/oauth/token`) },
    };
    for (const method of metadata.revocation_endpoint_auth_methods_supported ?? []) {
      if (method === "none") continue; // A public client's revocation: oauth.test.ts.
      const proof = proofs[method];
      expect(proof, method).toBeDefined();
      const issued = (await (
        await token({ client_id: installed.client_id, client_secret: installed.client_secret })
      ).json()) as { access_token: string };
      const revoked = await t.app.request("/oauth/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", ...proof?.headers },
        body: new URLSearchParams({ token: issued.access_token, ...proof?.body }).toString(),
      });
      expect([method, revoked.status]).toEqual([method, 200]);
      const after = await t.app.request(
        `/api/v1/projects/${t.harness.organization.projectId}/cases`,
        { headers: { authorization: `Bearer ${issued.access_token}` } },
      );
      expect([method, after.status]).toEqual([method, 401]);
    }
  });

  it("calls the API as the App, at its pinned API version, within its grants", async () => {
    const issued = (await (
      await token({ client_id: installed.client_id, client_secret: installed.client_secret })
    ).json()) as { access_token: string };
    const bearer = { authorization: `Bearer ${issued.access_token}` };
    const listed = await t.app.request(
      `/api/v1/projects/${t.harness.organization.projectId}/cases`,
      { headers: bearer },
    );
    expect(listed.status).toBe(200);
    expect(listed.headers.get("ofrecord-api-version")).toBe("2026-10-11");
    const body = (await listed.json()) as { meta: { channel: string; actor: { kind: string } } };
    expect(body.meta).toMatchObject({ channel: "app:ledger", actor: { kind: "app" } });
    const refused = await t.app.request("/api/v1/projects", { headers: bearer });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toBe(
      "Ledger was not granted list-projects. An administrator can grant it.",
    );
    const bad = await t.app.request("/api/v1/projects", {
      headers: { authorization: "Bearer apptoken_not-one" },
    });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toBe('Bearer error="invalid_token"');
    // Uninstalled, its token stops at once.
    await t.app.request(`/api/v1/installations/${installed.id}/uninstall`, {
      method: "POST",
      headers: await t.headersFor("admin"),
    });
    const after = await t.app.request(
      `/api/v1/projects/${t.harness.organization.projectId}/cases`,
      { headers: bearer },
    );
    expect(after.status).toBe(401);
  });
});
