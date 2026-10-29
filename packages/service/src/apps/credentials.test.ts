import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import type { AppManifest } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { one, rows } from "../session/index.ts";
import { asOwner, createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * An App's credentials and standing, as GitHub Apps keep theirs (wave 5 fixes): a token revoked on
 * its own (RFC 7009), a client secret and a signing secret rotated, failures at the token endpoint
 * slowed, keys of a usable size and assertions that say when they were made, a version that renames
 * the App waiting for approval, its last use shown, what an App's webhook hears held to what it
 * may read, and a callback's address kept sealed and forgotten once its wait is over.
 */

const AUDIENCE = "http://localhost:3000/oauth/token";

const manifest = (patch: Partial<AppManifest> = {}): AppManifest => ({
  slug: "cred-app",
  name: "Cred app",
  api_version: "2026-10-11",
  scopes: [
    { operation: "list-cases", purpose: "Find what it filed." },
    { operation: "start-case", purpose: "File a purchase." },
  ],
  hosts: [{ host: "127.0.0.1", purpose: "Its own receiver." }],
  ...patch,
});

type Installed = {
  id: string;
  name: string;
  client_id: string;
  client_secret: string;
  signing_secret: string;
  version: number;
  last_used_at: string | null;
  pending: { version: number; name: string } | null;
};

const assertion = (
  key: ReturnType<typeof generateKeyPairSync>["privateKey"],
  claims: Record<string, unknown>,
) => {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const body = `${part({ alg: "RS256", typ: "JWT" })}.${part(claims)}`;
  const signature = createSign("sha256").update(body).sign(key).toString("base64url");
  return `${body}.${signature}`;
};

describe.skipIf(!hasDatabase())("an App's credentials and standing", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
  });
  afterAll(async () => {
    await h?.close();
  });

  let n = 0;
  const install = (patch: Partial<AppManifest> = {}, sensitive: string[] = []) => {
    const slug = patch.slug ?? `cred-app-${++n}`;
    return h.run<Installed>("install-app", "admin", {
      manifest: manifest({ name: `Cred app ${n}`, ...patch, slug }),
      project_ids: [h.organization.projectId],
      sensitive,
    });
  };
  const issue = (clientId: string, clientSecret: string) =>
    h.service.apps.issueToken({ clientId, clientSecret, audience: [AUDIENCE] });
  const tokenOf = async (installed: Pick<Installed, "client_id" | "client_secret">) => {
    const issued = await issue(installed.client_id, installed.client_secret);
    if (!issued.ok) throw new Error(issued.description);
    return issued.tokens.access_token;
  };

  it("revokes one token on its own, as RFC 7009 asks, leaving the App's other tokens working", async () => {
    // Static review B5.
    const installed = await install();
    const [one_, two] = [await tokenOf(installed), await tokenOf(installed)];
    const revoke = (token: string, clientSecret = installed.client_secret, by = installed) =>
      h.service.apps.revoke({ token, clientId: by.client_id, clientSecret, audience: [AUDIENCE] });
    // The App proves itself, as at the token endpoint (RFC 7009, section 2.1).
    expect(await revoke(one_, "appsecret_wrong")).toMatchObject({ error: "invalid_client" });
    expect(await h.service.apps.resolve(one_)).not.toBeNull();
    // Another App cannot revoke this one's token.
    const other = await install();
    expect(await revoke(one_, other.client_secret, other)).toEqual({ ok: true });
    expect(await h.service.apps.resolve(one_)).not.toBeNull();
    expect(await revoke(one_)).toEqual({ ok: true });
    expect(await h.service.apps.resolve(one_)).toBeNull();
    expect(await h.service.apps.resolve(two)).not.toBeNull();
    // Revoking what is not a token of any App tells the caller nothing.
    expect(await revoke("apptoken_not-one")).toEqual({ ok: true });
  });

  it("rotates the client secret, the old one ending at once, and the signing secret with an overlap", async () => {
    const installed = await install();
    const rotated = await h.run<Installed & { client_secret: string }>(
      "update-installation",
      "admin",
      { installation_id: installed.id, rotate_client_secret: true },
    );
    expect(rotated.client_secret).toMatch(/^appsecret_/);
    expect(await issue(installed.client_id, installed.client_secret)).toMatchObject({
      ok: false,
      error: "invalid_client",
    });
    expect((await issue(installed.client_id, rotated.client_secret)).ok).toBe(true);
    const signing = await h.run<{
      signing_secret: string;
      previous_signing_secret_expires_at: string;
    }>("update-installation", "admin", {
      installation_id: installed.id,
      rotate_signing_secret: true,
    });
    expect(signing.signing_secret).toMatch(/^whsec_/);
    expect(signing.signing_secret).not.toBe(installed.signing_secret);
    expect(Date.parse(signing.previous_signing_secret_expires_at)).toBeGreaterThan(
      h.clock.now().getTime(),
    );
    expect(await h.auditDetails("installation.changed", installed.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rotated: "client_secret" }),
        expect.objectContaining({ rotated: "signing_secret" }),
      ]),
    );
  });

  it("slows a failing client after ten failures in a minute, recording none past them, yet never refuses its right proof", async () => {
    // Static review B9: an unauthenticated endpoint wrote an audit row on every refusal. Quality
    // H-4: anyone who knew the client id could then keep the App from getting tokens.
    const installed = await install();
    for (let i = 0; i < 10; i++)
      expect(await issue(installed.client_id, "appsecret_wrong")).toMatchObject({
        error: "invalid_client",
      });
    expect(await issue(installed.client_id, "appsecret_wrong")).toMatchObject({
      ok: false,
      error: "slow_down",
      description: "Too many failed requests for this app. Try again in a minute.",
    });
    expect((await issue(installed.client_id, installed.client_secret)).ok).toBe(true);
    const refusals = await h.sql("system", (tx) =>
      one<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM audit_events WHERE kind = 'installation.token_refused' AND subject_id = ${installed.id}`,
      ),
    );
    expect(refusals?.n).toBe(10);
    h.clock.advance(61_000);
    expect(await issue(installed.client_id, "appsecret_wrong")).toMatchObject({
      error: "invalid_client",
    });
  });

  it("answers invalid_client to a client id no Installation has, however often, and never slow_down", async () => {
    // Runtime audit R2-2: unknown ids filled the limiter, and a stranger's flood evicted a slowed client.
    for (let i = 0; i < 11; i++)
      expect(await issue("app_nobodyhasthisclientid", "appsecret_wrong")).toMatchObject({
        error: "invalid_client",
      });
    expect(await issue(`app_${"x".repeat(60 * 1024)}`, "appsecret_wrong")).toMatchObject({
      error: "invalid_client",
    });
  });

  it("refuses an RSA key under 2048 bits, and an assertion with no time it was made, or one made later", async () => {
    // Static review B10.
    const small = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const refused = await failure(
      install({ public_key: small.publicKey.export({ format: "jwk" }) as never }),
    );
    expect(refused.message).toMatch(/public key is not one OfRecord can check signatures with/);
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const installed = await install({
      public_key: pair.publicKey.export({ format: "jwk" }) as never,
    });
    const seconds = Math.floor(h.clock.now().getTime() / 1000);
    const claims = {
      iss: installed.client_id,
      sub: installed.client_id,
      aud: AUDIENCE,
      exp: seconds + 300,
    };
    const ask = (extra: Record<string, unknown>) =>
      h.service.apps.issueToken({
        clientId: installed.client_id,
        assertion: assertion(pair.privateKey, { ...claims, jti: randomUUID(), ...extra }),
        audience: [AUDIENCE],
      });
    expect(await ask({})).toMatchObject({
      error: "invalid_client",
      description: "The assertion needs an iat, the time it was made.",
    });
    expect(await ask({ iat: seconds + 600 })).toMatchObject({
      description: "The assertion says it was made in the future.",
    });
    expect((await ask({ iat: seconds - 30 })).ok).toBe(true);
  });

  /** An Installation with an RSA key, and a signer of assertions for it with fresh claims. */
  const keyed = async () => {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const installed = await install({
      public_key: pair.publicKey.export({ format: "jwk" }) as never,
    });
    const seconds = Math.floor(h.clock.now().getTime() / 1000);
    const claims = {
      iss: installed.client_id,
      sub: installed.client_id,
      aud: AUDIENCE,
      iat: seconds - 5,
      exp: seconds + 300,
      jti: randomUUID(),
    };
    const ask = (signed: string) =>
      h.service.apps.issueToken({
        clientId: installed.client_id,
        assertion: signed,
        audience: [AUDIENCE],
      });
    return { installed, pair, claims, ask };
  };

  it("finds the client from the assertion when the request names none, and binds a named one to it", async () => {
    const { pair, claims } = await keyed();
    const issued = await h.service.apps.issueToken({
      assertion: assertion(pair.privateKey, claims),
      audience: [AUDIENCE],
    });
    expect(issued.ok).toBe(true);
    // RFC 7521, section 4.2: a client_id the request names is the assertion's client, or nothing.
    const other = await keyed();
    expect(
      await h.service.apps.issueToken({
        clientId: other.installed.client_id,
        assertion: assertion(pair.privateKey, { ...claims, jti: randomUUID() }),
        audience: [AUDIENCE],
      }),
    ).toMatchObject({ error: "invalid_client" });
    expect(
      h.service.apps.owns((issued as { tokens: { access_token: string } }).tokens.access_token),
    ).toBe(true);
    expect(h.service.apps.owns("not-an-app-token")).toBe(false);
  });

  it("counts a replayed assertion as a failure, recording none once the client is slowed", async () => {
    // Quality H-4: a replay wrote a row every time and was never counted.
    const { installed, pair, claims, ask } = await keyed();
    const once = assertion(pair.privateKey, claims);
    expect((await ask(once)).ok).toBe(true);
    for (let i = 0; i < 10; i++) expect(await ask(once)).toMatchObject({ error: "invalid_grant" });
    expect(await ask(once)).toMatchObject({ error: "slow_down" });
    const replays = await h.sql("system", (tx) =>
      one<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM audit_events WHERE kind = 'installation.token_refused' AND subject_id = ${installed.id} AND detail->>'reason' = 'assertion_replayed'`,
      ),
    );
    expect(replays?.n).toBe(10);
  });

  it("refuses an assertion for another client, with no jti or one not a string, unsigned, or signed with a shared secret", async () => {
    const { pair, claims, ask } = await keyed();
    const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
    expect(
      await ask(assertion(pair.privateKey, { ...claims, iss: "app_someone_else" })),
    ).toMatchObject({
      error: "invalid_client",
      description: "The assertion names another client.",
    });
    expect(
      await ask(assertion(pair.privateKey, { ...claims, jti: randomUUID(), sub: "app_other" })),
    ).toMatchObject({ description: "The assertion names another client." });
    expect(await ask(assertion(pair.privateKey, { ...claims, jti: undefined }))).toMatchObject({
      description: "The assertion needs a jti, used once.",
    });
    expect(await ask(assertion(pair.privateKey, { ...claims, jti: 12345678 }))).toMatchObject({
      description: "The assertion needs a jti, used once.",
    });
    expect(
      await ask(assertion(pair.privateKey, { ...claims, jti: { id: "12345678" } })),
    ).toMatchObject({
      description: "The assertion needs a jti, used once.",
    });
    const body = (alg: string) =>
      `${part({ alg, typ: "JWT" })}.${part({ ...claims, jti: randomUUID() })}`;
    expect(await ask(`${body("none")}.`)).toMatchObject({
      description: "The assertion's signature does not verify.",
    });
    expect(await ask(`${body("HS256")}.${Buffer.from("x").toString("base64url")}`)).toMatchObject({
      description: "The assertion's signature does not verify.",
    });
    const unkeyed = await install();
    expect(
      await h.service.apps.issueToken({
        clientId: unkeyed.client_id,
        assertion: assertion(pair.privateKey, {
          ...claims,
          iss: unkeyed.client_id,
          sub: unkeyed.client_id,
        }),
        audience: [AUDIENCE],
      }),
    ).toMatchObject({ description: "This app has no public key to check an assertion with." });
  });

  it("holds a version that renames the App for approval, as one asking for more is held", async () => {
    // Static review B13: the history's display name drifted with an unapproved rename.
    const installed = await install();
    const submitted = await h.run<Installed>("submit-app-version", "admin", {
      installation_id: installed.id,
      manifest: manifest({ slug: `cred-app-${n}`, name: "Payroll export" }),
    });
    expect(submitted.name).toBe(installed.name);
    expect(submitted.pending).toMatchObject({ version: 2, name: "Payroll export" });
  });

  it("shows when an App's token was last used, kept at most once a minute", async () => {
    // Parity P-B2: GitHub and Linear show an installation's last use.
    const installed = await install();
    expect(installed.last_used_at).toBeNull();
    const token = await tokenOf(installed);
    await h.service.apps.resolve(token);
    const read = await h.run<Installed>("get-installation", "admin", {
      installation_id: installed.id,
    });
    expect(read.last_used_at).toBe(h.clock.now().toISOString());
  });

  it("purges an App's tokens a month after they expired", async () => {
    // Static review B17: installation_tokens was never purged.
    const installed = await install();
    await tokenOf(installed);
    h.clock.advance(32 * 86_400_000);
    await asOwner(
      h,
      ["installation_tokens"],
      sql.raw(
        `UPDATE installation_tokens SET expires_at = now() - interval '31 days' WHERE installation_id = '${installed.id}'`,
      ),
    );
    await h.worker.maintenance();
    const left = await h.sql("system", (tx) =>
      rows(tx, sql`SELECT id FROM installation_tokens WHERE installation_id = ${installed.id}`),
    );
    expect(left).toEqual([]);
  });

  it("answers 409 for an uninstalled App", async () => {
    // Static review B16.
    const installed = await install();
    await h.run("uninstall-app", "admin", { installation_id: installed.id });
    const changed = await failure(
      h.run("update-installation", "admin", {
        installation_id: installed.id,
        project_ids: [h.organization.projectId],
      }),
    );
    expect(changed).toMatchObject({ code: "conflict" });
  });
});
