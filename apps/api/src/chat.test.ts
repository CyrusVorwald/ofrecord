import { sealConnect } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEAMS_MESSAGES_PATH } from "./profile.ts";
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

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
  });
  afterAll(async () => {
    await t.close();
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
  });

  const token = () =>
    sealConnect(t.profile.ports.kms, { user, conversation, now: t.harness.clock.now() });

  it("asks a visitor to sign in before connecting, and names the account Teams named", async () => {
    const sealed = await token();
    const page = await t.app.request(`/chat/connect/${sealed}`);
    expect(page.status).toBe(200);
    const text = await page.text();
    expect(text).toContain("Sign in to OfRecord to connect the Teams account Ada in Teams.");
    expect(text).toContain(`name="return_to" value="/chat/connect/${sealed}"`);
    expect(page.headers.get("cache-control")).toBe("no-store");
  });

  it("confirms the account for a signed-in member, says what connecting lets it do, and connects it once", async () => {
    const sealed = await token();
    const cookie = await t.cookieFor("approver");
    const page = await t.app.request(`/chat/connect/${sealed}`, { headers: { cookie } });
    const text = await page.text();
    expect(text).toContain("Connect the Teams account Ada in Teams to OfRecord as Ada Approver?");
    expect(text).toContain(
      "Connect this Teams account. It can then decide as you on approval cards.",
    );
    expect(text).toContain("Only connect an account that is yours.");
    const connected = await t.postForm(`/chat/connect/${sealed}`, [], { cookie });
    expect(connected.status).toBe(200);
    expect(await connected.text()).toContain("Teams account connected");
    const again = await t.postForm(`/chat/connect/${sealed}`, [], { cookie });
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
      "This connect link is not valid. Choose Connect in Teams again.",
    );
    const sealed = await token();
    t.harness.clock.advance(11 * 60_000);
    const expired = await t.app.request(`/chat/connect/${sealed}`);
    expect(expired.status).toBe(410);
    expect(await expired.text()).toContain("This connect link has expired.");
  });
});
