import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * Graph's notification address and a calendar provider's return (wave 6, slice C), on the dev
 * profile, which takes notifications as SaaS does.
 */
describe.skipIf(!hasDatabase())("meeting platforms' and calendars' paths", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp();
  });
  afterAll(async () => {
    await t.close();
  });

  const notify = (organization: string, body: string, query = "") =>
    t.app.request(`/platforms/teams/notifications/${organization}${query}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://graph.microsoft.com" },
      body,
    });

  it("echoes Graph's validation challenge as plain text, from another origin, without a cookie", async () => {
    const answered = await notify(
      t.harness.organization.organizationId,
      "",
      "?validationToken=Validation%3A%20Testing%20client%20application",
    );
    expect(answered.status).toBe(200);
    expect(answered.headers.get("content-type")).toContain("text/plain");
    expect(await answered.text()).toBe("Validation: Testing client application");
  });

  it("answers 404 for no organization, 400 for a body that is not Graph's, and 202 once read", async () => {
    expect((await notify("not-an-id", "{}")).status).toBe(404);
    expect((await notify("00000000-0000-4000-8000-000000000999", "{}")).status).toBe(404);
    const org = t.harness.organization.organizationId;
    expect((await notify(org, "not json")).status).toBe(400);
    const unknown = JSON.stringify({
      value: [{ subscriptionId: "nobody", clientState: "x", changeType: "created" }],
    });
    expect((await notify(org, unknown)).status).toBe(202);
  });

  it("sends a calendar's return to sign-in without a session, and to the settings with one", async () => {
    const anonymous = await t.app.request("/calendar/connected?code=c&state=s");
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get("location")).toContain("/auth/sign-in");
    const cookie = await t.cookieFor("requester");
    const forged = await t.app.request("/calendar/connected?code=c&state=forged", {
      headers: { cookie },
    });
    expect(forged.headers.get("location")).toBe("/settings/calendar?calendar=expired");
    const cancelled = await t.app.request("/calendar/connected?error=access_denied&state=s", {
      headers: { cookie },
    });
    expect(cancelled.headers.get("location")).toBe("/settings/calendar");
  });
});
