import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tierReasons } from "../drafts/tiers.ts";
import type { Operation } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import {
  describeClient,
  identifyClient,
  redirectAllowed,
  register,
  registered,
} from "./clients.ts";
import { channelSlug } from "./operations.ts";

/**
 * MCP and OAuth clients (ADR 0013, section 9; docs/security.md, OAuth): how a client names itself,
 * the Organization's list, and each Member's connection, with every refusal OAuth asks for.
 */
describe("a client naming itself", () => {
  it("registers to the same id for the same app, its loopback port left out", () => {
    const a = register({ client_name: "Claude Code", redirect_uris: ["http://127.0.0.1:5000/cb"] });
    const b = register({ client_name: "Claude Code", redirect_uris: ["http://127.0.0.1:6000/cb"] });
    expect(a.ok && b.ok && a.client.clientId === b.client.clientId).toBe(true);
    if (!a.ok) return;
    expect(a.client.redirectUris).toEqual(["http://127.0.0.1/cb"]);
    expect(registered(a.client.clientId)).toEqual(a.client);
  });

  it("refuses a redirect that is not https or loopback, has a fragment, or is missing", () => {
    for (const redirect_uris of [["http://example.com/cb"], ["https://a.example/cb#x"], [], "x"])
      expect(register({ client_name: "X", redirect_uris }).ok).toBe(false);
  });

  it("matches a loopback redirect at any port, on localhost or 127.0.0.1, and any other exactly", () => {
    const uris = ["http://localhost/cb", "https://app.example/cb"];
    expect(redirectAllowed(uris, "http://localhost:4312/cb")).toBe(true);
    expect(redirectAllowed(uris, "http://127.0.0.1:4312/cb")).toBe(true);
    expect(redirectAllowed(uris, "http://localhost:4312/other")).toBe(false);
    expect(redirectAllowed(uris, "https://app.example/cb")).toBe(true);
    expect(redirectAllowed(uris, "https://app.example:444/cb")).toBe(false);
    expect(redirectAllowed(uris, "https://evil.example/cb")).toBe(false);
  });

  it("reads a metadata document that names itself, and refuses one that names another", async () => {
    const id = "https://client.example/oauth/metadata.json";
    const fetch = async () =>
      JSON.stringify({
        client_id: id,
        client_name: "Claude",
        redirect_uris: ["https://client.example/cb"],
      });
    expect(await describeClient(id, { metadataDocuments: true, fetch })).toEqual({
      clientId: id,
      kind: "metadata_document",
      name: "Claude",
      redirectUris: ["https://client.example/cb"],
    });
    const other = async () =>
      JSON.stringify({ client_id: "https://x.example/m", redirect_uris: ["https://x.example/cb"] });
    await expect(describeClient(id, { metadataDocuments: true, fetch: other })).rejects.toThrow(
      "That client's metadata document names another client id.",
    );
    await expect(describeClient(id, { metadataDocuments: false, fetch })).rejects.toThrow(
      /does not read client metadata documents/,
    );
    await expect(describeClient("some-client", { metadataDocuments: true, fetch })).rejects.toThrow(
      /not a client id OfRecord knows/,
    );
  });

  it("never reads a document on a private network, whether its address names the network or resolves to it", async () => {
    for (const id of [
      "https://127.0.0.1/client.json",
      "https://10.1.2.3/client.json",
      "https://169.254.169.254/latest",
      "https://[::ffff:7f00:1]/client.json",
      "https://[fd00::1]/client.json",
      // A name that resolves to the loopback address, refused at the address the socket would use.
      "https://localhost/client.json",
    ])
      await expect(describeClient(id, { metadataDocuments: true }), id).rejects.toThrow(
        "That client's metadata document is on a private network, which OfRecord does not read.",
      );
  });

  it("refuses a redirect URI that carries a user name or password", () => {
    expect(
      register({ client_name: "X", redirect_uris: ["https://user:pw@app.example/cb"] }),
    ).toMatchObject({ ok: false, error: "invalid_redirect_uri" });
  });

  it("identifies a client from its id alone, reading nothing, as the sign-in does", () => {
    const r = register({ client_name: "Claude Code", redirect_uris: [redirect] });
    if (!r.ok) throw new Error("registration refused");
    expect(identifyClient(r.client.clientId, { metadataDocuments: true })).toEqual(r.client);
    const id = "https://client.example/oauth/metadata.json";
    expect(identifyClient(id, { metadataDocuments: true })).toEqual({
      clientId: id,
      kind: "metadata_document",
      name: "client.example",
      redirectUris: null,
    });
    expect(identifyClient(id, { metadataDocuments: false })).toBeNull();
    expect(identifyClient("some-client", { metadataDocuments: true })).toBeNull();
  });

  it("names a client's channel once in the organization, numbering a repeat", () => {
    expect(channelSlug("Claude Code (test)", new Set())).toBe("claude-code-test");
    expect(channelSlug("Claude Code", new Set(["claude-code"]))).toBe("claude-code-2");
    expect(channelSlug("!!!", new Set())).toBe("client");
  });
});

describe("the draft gate", () => {
  const op = (o: Partial<Operation>) =>
    ({ name: "x", kind: "write", tier: 2, ...o }) as unknown as Operation;

  it("holds a judgement, a command, and a sensitive write, each with its reason", () => {
    expect(
      tierReasons(op({ name: "decide", kind: "command", tier: 4, tierByRequirementKind: true })),
    ).toEqual(["judgement"]);
    expect(tierReasons(op({ name: "close-case", kind: "command", tier: 3 }))).toEqual(["command"]);
    expect(tierReasons(op({ name: "create-comment", assistant: "draft" }))).toEqual(["text"]);
    expect(tierReasons(op({ name: "delete-view", assistant: "draft", destructive: true }))).toEqual(
      ["removes"],
    );
    expect(tierReasons(op({ name: "invite-member", assistant: "draft" }))).toEqual(["access"]);
    expect(tierReasons(op({ name: "create-record" }))).toEqual([]);
  });
});

const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const resource = "http://localhost:3000/mcp";
const redirect = "http://127.0.0.1:43123/cb";

describe.skipIf(!hasDatabase())("a member's connection", () => {
  let h: Harness;
  let clientId: string;

  beforeAll(async () => {
    h = await createHarness();
    const r = register({ client_name: "Claude Code", redirect_uris: [redirect] });
    if (!r.ok) throw new Error("registration refused");
    clientId = r.client.clientId;
    await h.run("allow-oauth-client", "admin", { client_id: clientId });
  });
  afterAll(() => h.close());

  const session = () => h.caller("approver").session;
  const code = async () => {
    const client = await h.service.oauth.allowed(session(), clientId);
    if (!client) throw new Error("not allowed");
    return h.service.oauth.issueCode(session(), {
      client,
      scope: "read write",
      resource,
      redirectUri: redirect,
      codeChallenge: challenge,
    });
  };
  const exchange = (c: string, extra: Record<string, string> = {}) =>
    h.service.oauth.exchangeCode({
      code: c,
      codeVerifier: verifier,
      clientId,
      redirectUri: redirect,
      resource,
      ...extra,
    });

  it("refuses allowing a client twice", async () => {
    await expect(h.run("allow-oauth-client", "admin", { client_id: clientId })).rejects.toThrow(
      "This client is already allowed.",
    );
  });

  it("exchanges a code once, for tokens that act as the member in their organization", async () => {
    const answered = await exchange(await code());
    if (!answered.ok) throw new Error(answered.description);
    expect(answered.tokens).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "read write",
    });
    const resolved = await h.service.oauth.resolve(answered.tokens.access_token);
    expect(resolved).toMatchObject({
      session: { organizationId: h.organization.organizationId, actorId: h.people.approver.id },
      resource,
      client: { slug: "claude-code" },
    });
  });

  it("refuses a wrong verifier, another redirect, another resource, and another client", async () => {
    const c = await code();
    expect(await exchange(c, { codeVerifier: "w".repeat(43) })).toMatchObject({
      ok: false,
      error: "invalid_grant",
    });
    expect(await exchange(c, { redirectUri: "http://127.0.0.1:1/other" })).toMatchObject({
      error: "invalid_grant",
    });
    expect(await exchange(c, { resource: "https://elsewhere.example/mcp" })).toMatchObject({
      error: "invalid_target",
    });
    expect(await exchange(c, { clientId: "ofr_client_other" })).toMatchObject({
      error: "invalid_grant",
    });
  });

  it("ends the connection when its code is used twice", async () => {
    const c = await code();
    const first = await exchange(c);
    if (!first.ok) throw new Error(first.description);
    expect(await exchange(c)).toMatchObject({
      ok: false,
      description: "That code was already used.",
    });
    expect(await h.service.oauth.resolve(first.tokens.access_token)).toBeNull();
  });

  it("rotates both tokens on refresh, and ends the connection when a replaced refresh token comes back", async () => {
    const first = await exchange(await code());
    if (!first.ok) throw new Error(first.description);
    const refresh = (token: string) =>
      h.service.oauth.refresh({ refreshToken: token, clientId, resource: undefined });
    const second = await refresh(first.tokens.refresh_token);
    if (!second.ok) throw new Error(second.description);
    expect(second.tokens.refresh_token).not.toBe(first.tokens.refresh_token);
    expect(await h.service.oauth.resolve(first.tokens.access_token)).toBeNull();
    expect(await h.service.oauth.resolve(second.tokens.access_token)).not.toBeNull();
    expect(await refresh(first.tokens.refresh_token)).toMatchObject({
      ok: false,
      error: "invalid_grant",
    });
    expect(await h.service.oauth.resolve(second.tokens.access_token)).toBeNull();
    const kinds = await h.sql("admin", (tx) =>
      rows<{ kind: string }>(tx, sql`SELECT kind FROM audit_events WHERE kind LIKE 'oauth%'`),
    );
    expect(kinds.map((r) => r.kind)).toContain("oauth.replayed");
  });

  const refresh = (token: string) =>
    h.service.oauth.refresh({ refreshToken: token, clientId, resource: undefined });
  const replays = async () =>
    (
      await h.sql("admin", (tx) =>
        rows<{ kind: string }>(
          tx,
          sql`SELECT kind FROM audit_events WHERE kind = 'oauth.replayed'`,
        ),
      )
    ).length;

  it("exchanges a code once even when two exchanges race, and ends the connection (RFC 9700, section 4.14)", async () => {
    const before = await replays();
    const c = await code();
    const [a, b] = await Promise.all([exchange(c), exchange(c)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const won = a.ok ? a : b.ok ? b : null;
    if (!won) throw new Error("neither exchange succeeded");
    // The loser could be the thief: the tokens the winner got stop too.
    expect(await h.service.oauth.resolve(won.tokens.access_token)).toBeNull();
    expect(await replays()).toBe(before + 1);
  });

  it("refreshes once when one refresh token is raced twice, and ends the connection", async () => {
    const first = await exchange(await code());
    if (!first.ok) throw new Error(first.description);
    const [a, b] = await Promise.all([
      refresh(first.tokens.refresh_token),
      refresh(first.tokens.refresh_token),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const won = a.ok ? a : b.ok ? b : null;
    if (!won) throw new Error("neither refresh succeeded");
    expect(await h.service.oauth.resolve(won.tokens.access_token)).toBeNull();
    expect(await refresh(won.tokens.refresh_token)).toMatchObject({ ok: false });
  });

  it("ends the connection when any earlier refresh token of it comes back, not only the last one replaced", async () => {
    const first = await exchange(await code());
    if (!first.ok) throw new Error(first.description);
    const second = await refresh(first.tokens.refresh_token);
    if (!second.ok) throw new Error(second.description);
    const third = await refresh(second.tokens.refresh_token);
    if (!third.ok) throw new Error(third.description);
    // The first one is two generations back.
    expect(await refresh(first.tokens.refresh_token)).toMatchObject({
      ok: false,
      error: "invalid_grant",
      description: "That refresh token was already used. Sign in again.",
    });
    expect(await h.service.oauth.resolve(third.tokens.access_token)).toBeNull();
    expect(await refresh(third.tokens.refresh_token)).toMatchObject({ ok: false });
  });

  it("refreshes for at most 90 days from the sign-in, however often it renews", async () => {
    const started = h.clock.now();
    try {
      let current = await exchange(await code());
      for (let day = 25; day < 90; day += 25) {
        if (!current.ok) throw new Error(current.description);
        h.clock.set(new Date(started.getTime() + day * 86_400_000));
        current = await refresh(current.tokens.refresh_token);
      }
      if (!current.ok) throw new Error(current.description);
      h.clock.set(new Date(started.getTime() + 90 * 86_400_000 + 1000));
      expect(await refresh(current.tokens.refresh_token)).toMatchObject({
        ok: false,
        error: "invalid_grant",
      });
    } finally {
      h.clock.set(started);
    }
  });

  it("revokes a token only for the client it was issued to (RFC 7009, section 2.1)", async () => {
    const answered = await exchange(await code());
    if (!answered.ok) throw new Error(answered.description);
    const { access_token, refresh_token } = answered.tokens;
    // Another client, an unknown token, or a code: nothing ends.
    await h.service.oauth.revoke({ token: refresh_token, clientId: "ofr_client_other" });
    await h.service.oauth.revoke({ token: "not-a-token", clientId });
    expect(await h.service.oauth.resolve(access_token)).not.toBeNull();
    // The client it was issued to ends the connection, by either token.
    await h.service.oauth.revoke({ token: refresh_token, clientId });
    expect(await h.service.oauth.resolve(access_token)).toBeNull();
  });

  it("lists a person's own connections, one per client, and disconnects one at once", async () => {
    const answered = await exchange(await code());
    if (!answered.ok) throw new Error(answered.description);
    const mine = await h.run<{
      items: { oauth_client_id: string; name: string; channel: string }[];
    }>("list-connections", "approver", {});
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({ name: "Claude Code", channel: "mcp:claude-code" });
    expect((await h.run<{ items: unknown[] }>("list-connections", "reviewer", {})).items).toEqual(
      [],
    );
    const id = mine.items[0]?.oauth_client_id;
    // Another member disconnecting it changes nothing of the approver's.
    expect(await h.run("disconnect-connection", "reviewer", { oauth_client_id: id })).toEqual({
      ended: 0,
    });
    expect(await h.service.oauth.resolve(answered.tokens.access_token)).not.toBeNull();
    const ended = await h.run<{ ended: number }>("disconnect-connection", "approver", {
      oauth_client_id: id,
    });
    expect(ended.ended).toBeGreaterThan(0);
    expect(await h.service.oauth.resolve(answered.tokens.access_token)).toBeNull();
    expect((await h.run<{ items: unknown[] }>("list-connections", "approver", {})).items).toEqual(
      [],
    );
    expect(await h.auditDetails("oauth.disconnected", id as string)).toHaveLength(1);
  });

  it("ends a member's tokens when they are removed, and every token of a revoked client", async () => {
    const answered = await exchange(await code());
    if (!answered.ok) throw new Error(answered.description);
    const restore = await h.removeMember("approver");
    expect(await h.service.oauth.resolve(answered.tokens.access_token)).toBeNull();
    await restore();
    const again = await exchange(await code());
    if (!again.ok) throw new Error(again.description);
    expect(await h.service.oauth.resolve(again.tokens.access_token)).not.toBeNull();
    const listed = (await h.run("list-oauth-clients", "admin", {})) as { items: { id: string }[] };
    const revoked = (await h.run("revoke-oauth-client", "admin", {
      oauth_client_id: listed.items[0]?.id,
    })) as { revoked_at: string | null };
    expect(revoked.revoked_at).not.toBeNull();
    expect(await h.service.oauth.resolve(again.tokens.access_token)).toBeNull();
    expect(await h.service.oauth.allowed(session(), clientId)).toBeNull();
  });
});
