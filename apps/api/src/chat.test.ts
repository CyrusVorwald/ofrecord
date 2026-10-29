import { createHmac } from "node:crypto";
import type { ChatPorts } from "@ofrecord/ports";
import type { Service } from "@ofrecord/service";
import { readZip, sealConnect } from "@ofrecord/service/testing";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindChat } from "./chat.ts";
import { SLACK_ACTIONS_PATH, SLACK_EVENTS_PATH, TEAMS_MESSAGES_PATH } from "./profile.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * The bot's messaging endpoint and the Connect page (ADR 0014). Every post to the endpoint is
 * verified before its body is read: one with no token, or a token that is not a signed JWT, is
 * refused with 401 and nothing recorded. The full loop through the local fake Teams, signed as
 * Microsoft signs, runs in the browser tests (apps/web/e2e/teams-approve.spec.ts) and the adapter's
 * own tests.
 */
describe.skipIf(!hasDatabase())("approving from Teams through the API", () => {
  let t: TestApp;
  const user = {
    tenantId: "72f988bf-86f1-41af-91ab-2d7cd011db47",
    userId: "aad-api",
    name: "Ada in Teams",
  };
  const conversation = { serviceUrl: "https://smba.example.test/teams/", conversationId: "a:api" };

  const lines: string[] = [];
  beforeAll(async () => {
    t = await testApp({ harnessClock: true, accessLog: (line) => lines.push(line) });
  });
  afterAll(async () => {
    await t?.close();
  });

  const post = (body: string, authorization?: string) =>
    t.app.request(TEAMS_MESSAGES_PATH, {
      method: "POST",
      headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
      body,
    });

  it("refuses a post with no token, or a token that is not a signed JWT, with 401 before reading it", async () => {
    const press = JSON.stringify({
      type: "invoke",
      name: "adaptiveCard/action",
      serviceUrl: conversation.serviceUrl,
    });
    for (const authorization of [undefined, "Basic abc", "Bearer not-a-jwt", "Bearer a.b.c"]) {
      const answered = await post(press, authorization);
      expect(answered.status, String(authorization)).toBe(401);
      expect(await answered.json()).toEqual({ error: { code: "unauthorized" } });
    }
    // Even a body that is not JSON is refused for its token first.
    expect((await post("not json")).status).toBe(401);
    // A card's activity may carry up to 256 KB, as Slack's, past the API's own 64 KB (static review C-8).
    expect((await post(JSON.stringify({ type: "invoke", pad: "x".repeat(100_000) }))).status).toBe(
      401,
    );
    expect((await post("x".repeat(300_000))).status).toBe(413);
  });

  it("writes a refused post's reason as its access line's note, and nothing else (B-12)", async () => {
    const warned = vi.spyOn(console, "warn");
    try {
      lines.length = 0;
      const answered = await post(JSON.stringify({ type: "message" }), "Bearer not-a-jwt");
      expect(answered.status).toBe(401);
      const line = JSON.parse(lines.at(-1) ?? "{}") as { status: number; note?: string };
      expect(line.status).toBe(401);
      expect(line.note).toMatch(/^chat\.refused: ./);
      expect(warned).not.toHaveBeenCalled();
    } finally {
      warned.mockRestore();
    }
  });

  const token = () =>
    sealConnect(t.profile.ports.kms, {
      platform: "teams",
      user,
      conversation,
      now: t.harness.clock.now(),
    });

  it("asks a visitor to sign in before connecting, and names the account Teams named", async () => {
    const sealed = await token();
    const page = await t.app.request(`/chat/connect/${sealed}`);
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toContain("Sign in to OfRecord to connect the Teams account Ada in Teams.");
    expect(text).toContain(`name="return_to" value="/chat/connect/${sealed}"`);
    expect(page.headers.get("cache-control")).toBe("no-store");
  });

  it("confirms the account for a signed-in member, sends the account a code, and connects it once the code comes back", async () => {
    // The code goes to the account's own conversation (static review C-2); the test keeps it.
    const posted: { conversationId: string; title: string }[] = [];
    const teams = t.profile.ports.chat?.teams;
    if (!teams) throw new Error("the dev profile serves Teams");
    teams.post = async (to, card) => {
      const conversationId = to.conversation?.conversationId ?? "";
      posted.push({ conversationId, title: card.title });
      return { serviceUrl: conversation.serviceUrl, conversationId, messageId: "m-code" };
    };
    const sealed = await token();
    const cookie = await t.cookieFor("approver");
    const page = await t.app.request(`/chat/connect/${sealed}`, { headers: { cookie } });
    const text = await page.text();
    expect(text).toContain("Connect the Teams account Ada in Teams to OfRecord as Ada Approver?");
    expect(text).toContain("Connect this account. It can then decide as you on approval cards.");
    expect(text).toContain("Next, OfRecord sends a code to this Teams account.");
    const asked = await t.postForm(`/chat/connect/${sealed}`, [], { cookie });
    expect(asked.status).toBe(200);
    const form = await asked.text();
    expect(form).toContain("OfRecord sent a code to the Teams account Ada in Teams.");
    expect(posted).toEqual([
      {
        conversationId: conversation.conversationId,
        title: expect.stringMatching(/^Your OfRecord code is \d{3} \d{3}$/),
      },
    ]);
    const code = (posted[0]?.title ?? "").slice(-7);
    const pending = /name="pending" value="([^"]+)"/.exec(form)?.[1] ?? "";
    const wrong = await t.postForm(
      `/chat/connect/${sealed}/code`,
      [
        ["pending", pending],
        ["code", code === "000 000" ? "111 111" : "000 000"],
      ],
      { cookie },
    );
    expect(wrong.status).toBe(400);
    expect(await wrong.text()).toContain("That code is not the one OfRecord sent");
    const connected = await t.postForm(
      `/chat/connect/${sealed}/code`,
      [
        ["pending", pending],
        ["code", code],
      ],
      { cookie },
    );
    expect(connected.status).toBe(200);
    expect(await connected.text()).toContain("Teams account connected");
    const again = await t.postForm(
      `/chat/connect/${sealed}/code`,
      [
        ["pending", pending],
        ["code", code],
      ],
      { cookie },
    );
    expect(again.status).toBe(400);
    expect(await again.text()).toContain(
      "This connect link was already used. Choose Connect in Teams again.",
    );
    const listed = await t.app.request("/api/v1/chat-identities", {
      headers: await t.headersFor("approver"),
    });
    expect(((await listed.json()) as { items: unknown[]; teams: boolean }).items).toHaveLength(1);
  });

  it("says a link that is not one OfRecord made, or that expired, does not connect", async () => {
    const forged = await t.app.request("/chat/connect/abc");
    expect(forged.status).toBe(404);
    expect(await forged.text()).toContain(
      "This connect link is not valid. Connect your account again.",
    );
    const sealed = await token();
    t.harness.clock.advance(11 * 60_000);
    const expired = await t.app.request(`/chat/connect/${sealed}`);
    expect(expired.status).toBe(410);
    expect(await expired.text()).toContain("This connect link has expired.");
  });
});

/**
 * Slack's Interactivity URL and its browser sign-ins (ADR 0014). Every post is checked against the
 * app's signing secret and a five-minute window before its body is parsed; a press of Open in
 * OfRecord, which Slack reports too, is answered with 200 and nothing. The full loop through the
 * local fake Slack runs in the browser tests (apps/web/e2e/slack-approve.spec.ts), the service's
 * tests, and the adapter's own.
 */
describe.skipIf(!hasDatabase())("approving from Slack through the API", () => {
  let t: TestApp;
  let secret = "";

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    secret = await t.profile.ports.kms.getSecret("slack-signing-secret");
  });
  afterAll(async () => {
    await t?.close();
  });

  const form = (payload: object) =>
    new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const signed = (body: string, key = secret, at = Math.floor(Date.now() / 1000)) => ({
    "x-slack-request-timestamp": String(at),
    "x-slack-signature": `v0=${createHmac("sha256", key).update(`v0:${at}:${body}`).digest("hex")}`,
  });
  const post = (body: string, headers: Record<string, string>) =>
    t.app.request(SLACK_ACTIONS_PATH, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body,
    });
  const open = form({
    type: "block_actions",
    api_app_id: "A0DEVAPP001",
    trigger_id: "1.2.3",
    user: { id: "U1", team_id: "T1" },
    team: { id: "T1" },
    channel: { id: "D1" },
    actions: [{ action_id: "open", url: "https://example.test" }],
  });

  it("refuses a post that is unsigned, signed with another secret, or replayed, with 401 before parsing it", async () => {
    const old = Math.floor(Date.now() / 1000) - 6 * 60;
    for (const headers of [{}, signed(open, "another-secret"), signed(open, secret, old)]) {
      const answered = await post(open, headers);
      expect(answered.status).toBe(401);
      expect(await answered.json()).toEqual({ error: { code: "unauthorized" } });
    }
    expect((await post("not a form", {})).status).toBe(401);
  });

  it("answers a signed press of Open in OfRecord with 200 and nothing, and a signed body that is not Slack's with 400", async () => {
    const answered = await post(open, signed(open));
    expect(answered.status).toBe(200);
    expect(await answered.text()).toBe("");
    expect((await post("payload=%7B", signed("payload=%7B"))).status).toBe(400);
  });

  it("answers its Events URL: the signed check with its challenge, a link it has nothing to show for with 200 at once, and the unsigned with 401 (CMP-7)", async () => {
    const event = (body: string, headers: Record<string, string>) =>
      t.app.request(SLACK_EVENTS_PATH, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
      });
    const check = JSON.stringify({ token: "t", challenge: "c0ffee", type: "url_verification" });
    const answered = await event(check, signed(check));
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({ challenge: "c0ffee" });
    const refused = await event(check, signed(check, "another-secret"));
    expect(refused.status).toBe(401);
    // A replay past Slack's five minutes is refused as a forgery is (review N7).
    const old = Math.floor(Date.now() / 1000) - 6 * 60;
    expect((await event(check, signed(check, secret, old))).status).toBe(401);
    // A link from a workspace no organization added: answered at once, and nothing is sent after.
    const shared = JSON.stringify({
      type: "event_callback",
      api_app_id: "A0DEVAPP001",
      team_id: "T0NOBODY01",
      authorizations: [{ team_id: "T0NOBODY01", is_enterprise_install: false }],
      event: {
        type: "link_shared",
        channel: "C1",
        user: "U1",
        message_ts: "1.2",
        links: [
          {
            url: `${t.profile.publicUrl}/projects/purchasing/cases/0199d0a1-0000-7000-8000-0000000000c1`,
          },
        ],
      },
    });
    const linked = await event(shared, signed(shared));
    expect(linked.status).toBe(200);
    expect(await linked.text()).toBe("");
  });

  it("starts Add to Slack for an administrator only, and Sign in with Slack for anyone signed in, each with a sealed state", async () => {
    const away = await t.app.request("/chat/slack/connect");
    expect(away.status).toBe(302);
    expect(away.headers.get("location")).toBe("/auth/sign-in?return_to=%2Fchat%2Fslack%2Fconnect");
    const signIn = await t.app.request("/chat/slack/connect", {
      headers: { cookie: await t.cookieFor("approver") },
    });
    const to = new URL(signIn.headers.get("location") ?? "");
    expect(to.pathname).toBe("/fake-slack/openid/connect/authorize");
    expect(to.searchParams.get("scope")).toBe("openid profile");
    expect(to.searchParams.get("redirect_uri")).toMatch(/\/chat\/slack\/connected$/);
    expect(to.searchParams.get("state")).toBeTruthy();
    const refused = await t.app.request("/chat/slack/install", {
      headers: { cookie: await t.cookieFor("approver") },
    });
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Slack not added");
    const install = await t.app.request("/chat/slack/install", {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(new URL(install.headers.get("location") ?? "").pathname).toBe(
      "/fake-slack/oauth/v2/authorize",
    );
    // A return Slack cancelled changes nothing, and the page says so (wave 7, SA-12).
    const cancelled = await t.app.request("/chat/slack/installed?error=access_denied&state=x", {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(cancelled.headers.get("location")).toBe("/settings/organization?slack=cancelled");
    const notConnected = await t.app.request("/chat/slack/connected?error=access_denied", {
      headers: { cookie: await t.cookieFor("approver") },
    });
    expect(notConnected.headers.get("location")).toBe("/settings/notifications?slack=cancelled");
    const forged = await t.app.request("/chat/slack/connected?code=c&state=forged", {
      headers: { cookie: await t.cookieFor("approver") },
    });
    expect(forged.status).toBe(400);
    expect(await forged.text()).toContain(
      "This Slack sign-in has expired or is not yours. Choose Connect Slack again in settings.",
    );
  });

  it("asks a Slack return without a session to sign in, back to the page its trip returns to saying it expired, doing nothing (B-10)", async () => {
    const away = await t.app.request("/chat/slack/connected?code=c&state=s");
    expect(away.status).toBe(302);
    // The code Slack sent is dropped, so the page says the trip did not finish.
    expect(away.headers.get("location")).toBe(
      "/auth/sign-in?return_to=%2Fsettings%2Fnotifications%3Fslack%3Dexpired",
    );
    const fromDirectory = await t.app.request("/chat/slack/installed?code=c&state=s", {
      headers: { cookie: "ofrecord_slack_back=integrations" },
    });
    expect(fromDirectory.headers.get("location")).toBe(
      "/auth/sign-in?return_to=%2Fsettings%2Fintegrations%3Fslack%3Dexpired",
    );
    // A cancel in Slack sent nothing to drop: the page alone.
    const cancelled = await t.app.request("/chat/slack/connected?error=access_denied");
    expect(cancelled.headers.get("location")).toBe(
      "/auth/sign-in?return_to=%2Fsettings%2Fnotifications",
    );
  });

  it("brings a Slack trip started from the integrations directory back there, by a name and never an address", async () => {
    const admin = await t.cookieFor("admin");
    const started = await t.app.request("/chat/slack/install?from=integrations", {
      headers: { cookie: admin },
    });
    const kept = started.headers.get("set-cookie") ?? "";
    expect(kept).toMatch(/^ofrecord_slack_back=integrations;/);
    expect(kept).toContain("Path=/chat/slack/installed");
    expect(kept).toContain("HttpOnly");
    const back = await t.app.request("/chat/slack/installed?error=access_denied", {
      headers: { cookie: `${admin}; ofrecord_slack_back=integrations` },
    });
    expect(back.headers.get("location")).toBe("/settings/integrations?slack=cancelled");
    // The return forgets it, and any other value is the page Slack's trip belongs to.
    expect(back.headers.get("set-cookie")).toMatch(/^ofrecord_slack_back=;/);
    const other = await t.app.request("/chat/slack/installed?error=access_denied", {
      headers: { cookie: `${admin}; ofrecord_slack_back=https%3A%2F%2Fevil.example` },
    });
    expect(other.headers.get("location")).toBe("/settings/organization?slack=cancelled");
    const strange = await t.app.request("/chat/slack/install?from=https://evil.example", {
      headers: { cookie: admin },
    });
    expect(strange.headers.get("set-cookie") ?? "").not.toContain("ofrecord_slack_back");
    // Signed out, the sign-in comes back to the same start, still from the directory.
    const away = await t.app.request("/chat/slack/connect?from=integrations");
    expect(away.headers.get("location")).toBe(
      "/auth/sign-in?return_to=%2Fchat%2Fslack%2Fconnect%3Ffrom%3Dintegrations",
    );
  });
});

/**
 * OfRecord in Teams (ADR 0014, Boundary installs): the app package an administrator uploads, and
 * the tab's sign-in, which takes only a Teams single sign-on token the adapter verifies. The token
 * checks themselves run in the adapter's tests against the fake Teams' Entra keys.
 */
describe.skipIf(!hasDatabase())("OfRecord in Teams", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
  });
  afterAll(async () => {
    await t?.close();
  });

  it("serves the Teams app package: the tabs, single sign-on for the app on this host, and the bot the profile draws cards with", async () => {
    const answered = await t.app.request("/chat/teams/app.zip");
    expect(answered.status).toBe(200);
    expect(answered.headers.get("content-type")).toBe("application/zip");
    // Read as an unzip reads it, each file whole (quality api B-4, T:T-9).
    const files = new Map(
      readZip(new Uint8Array(await answered.arrayBuffer())).map((e) => [e.path, e.data]),
    );
    expect([...files.keys()]).toEqual(["manifest.json", "color.png", "outline.png"]);
    for (const icon of ["color.png", "outline.png"])
      expect([...(files.get(icon)?.subarray(0, 8) ?? [])]).toEqual([
        137, 80, 78, 71, 13, 10, 26, 10,
      ]);
    const manifest = JSON.parse(Buffer.from(files.get("manifest.json") ?? []).toString("utf8")) as {
      staticTabs: { entityId: string; contentUrl: string }[];
      webApplicationInfo: { resource: string };
      bots?: { scopes: string[] }[];
      composeExtensions?: { messageHandlers: { type: string; value: { domains: string[] } }[] }[];
      validDomains: string[];
      authorization?: { permissions: { resourceSpecific: { name: string; type: string }[] } };
    };
    const host = new URL(t.profile.publicUrl).host;
    expect(manifest.staticTabs.map((s) => s.entityId)).toEqual(["work", "inbox"]);
    expect(manifest.staticTabs[0]?.contentUrl).toMatch(/\/teams\?host=teams&view=work$/);
    expect(manifest.webApplicationInfo.resource).toMatch(new RegExp(`^api://${host}/`));
    expect(manifest.validDomains).toEqual([host]);
    expect(manifest.bots).toHaveLength(1);
    // The dev profile reads pasted Teams links: a team's or chat's owner grants read-only access
    // to its messages by adding the app there, never a tenant-wide permission (slice K2).
    expect(manifest.bots?.[0]?.scopes).toEqual(["personal", "team", "groupChat"]);
    // A case's address pasted on this host is previewed by the bot (wave 7, CMP-7).
    expect(manifest.composeExtensions?.[0]?.messageHandlers).toEqual([
      { type: "link", value: { domains: [host] } },
    ]);
    expect(manifest.authorization?.permissions.resourceSpecific).toEqual([
      { name: "ChannelMessage.Read.Group", type: "Application" },
      { name: "ChatMessage.Read.Chat", type: "Application" },
      { name: "ChannelMember.Read.Group", type: "Application" },
      { name: "ChatMember.Read.Chat", type: "Application" },
    ]);
  });

  it("refuses a tab sign-in with no token, or one that is not a signed token", async () => {
    const post = (body: unknown) =>
      t.app.request("/auth/teams", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post({})).status).toBe(400);
    const forged = await post({ token: "not-a-token" });
    expect(forged.status).toBe(401);
    expect(forged.headers.get("set-cookie")).toBeNull();
  });
});

/**
 * The tab's session cookie as a browser is sent it, from a tab and a service that sign the person
 * in: partitioned for Teams' frame and `Secure` always, and `__Host-` on an HTTPS deployment as the
 * session cookie is (quality api A-12).
 */
describe("the Teams tab's session cookie", () => {
  const tabCookie = async (publicUrl: string) => {
    const app = new Hono();
    const chat = {
      teams: { tab: { signIn: async () => ({ tenantId: "tenant", userId: "person" }) } },
    } as unknown as ChatPorts;
    const service = {
      signInFromTeamsTab: async () => ({}),
      sessions: { create: async () => ({ token: "tok" }) },
    } as unknown as Service;
    bindChat(app, { service, chat, defaultOrganizationSlug: "acme", publicUrl });
    const answered = await app.request("/auth/teams", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "sso" }),
    });
    expect(answered.status).toBe(204);
    return answered.headers.get("set-cookie");
  };

  it("is __Host- on HTTPS, and keeps its bare name on plain HTTP", async () => {
    const rest = "Max-Age=43200; Path=/; HttpOnly; Secure; SameSite=None; Partitioned";
    expect(await tabCookie("https://ofrecord.example")).toBe(
      `__Host-ofrecord_session=tok; ${rest}`,
    );
    expect(await tabCookie("http://localhost:3000")).toBe(`ofrecord_session=tok; ${rest}`);
  });
});
