import { ServiceError } from "@ofrecord/service";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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
    await t?.close();
  });

  const notify = (organization: string, body: string, query = "") =>
    t.app.request(`/platforms/teams/notifications/${organization}${query}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://graph.microsoft.com" },
      body,
    });

  it("answers Graph's validation challenge as the adapter built it, plain text, from another origin, without a cookie", async () => {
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

  it("sends a calendar's or mailbox's return to sign-in without a session, saying it expired, and to the settings with one", async () => {
    const anonymous = await t.app.request("/calendar/connected?code=c&state=s");
    expect(anonymous.status).toBe(302);
    // The code is dropped, so the page signed in to says the trip did not finish.
    expect(anonymous.headers.get("location")).toBe(
      "/auth/sign-in?return_to=%2Fsettings%2Fcalendar%3Fcalendar%3Dexpired",
    );
    // A cancel sent nothing to drop: the page alone.
    const away = await t.app.request("/calendar/connected?error=access_denied&state=s");
    expect(away.headers.get("location")).toBe("/auth/sign-in?return_to=%2Fsettings%2Fcalendar");
    const mailbox = await t.app.request("/accounts/connected?code=c&state=s");
    expect(mailbox.headers.get("location")).toBe(
      "/auth/sign-in?return_to=%2Fsettings%2Faccounts%3Faccount%3Dexpired",
    );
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

  it("sends the tenant consent's returns to sign-in without a session, saying they expired, and declined, forged, or unavailable to the settings (SB-1)", async () => {
    const anonymous = await t.app.request(
      "/microsoft/consented?tenant=x&state=s&admin_consent=True",
    );
    expect(anonymous.headers.get("location")).toBe(
      "/auth/sign-in?return_to=%2Fsettings%2Forganization%3Ftenant%3Dexpired",
    );
    const unsigned = await t.app.request("/microsoft/signed-in?code=c&state=s");
    expect(unsigned.headers.get("location")).toBe(
      "/auth/sign-in?return_to=%2Fsettings%2Forganization%3Ftenant%3Dexpired",
    );
    const cookie = await t.cookieFor("admin");
    const at = (path: string) => t.app.request(path, { headers: { cookie } });
    const declined = await at("/microsoft/consented?error=access_denied&state=s");
    expect(declined.headers.get("location")).toBe("/settings/organization?tenant=declined");
    const forged = await at(
      "/microsoft/consented?tenant=11111111-2222-4333-8444-555555555555&state=forged&admin_consent=True",
    );
    expect(forged.headers.get("location")).toBe("/settings/organization?tenant=expired");
    const signedIn = await at("/microsoft/signed-in?code=c&state=forged");
    expect(signedIn.headers.get("location")).toBe("/settings/organization?tenant=expired");
  });

  it("says a tenant another organization holds is taken, and a deployment that reads its own tenant an expired trip", async () => {
    const cookie = await t.cookieFor("admin");
    const finish = vi.spyOn(t.service.microsoftTenant, "finish");
    const returned = async (error: ServiceError) => {
      finish.mockRejectedValueOnce(error);
      const back = await t.app.request("/microsoft/signed-in?code=c&state=s", {
        headers: { cookie },
      });
      return back.headers.get("location");
    };
    try {
      // The service answers a tenant another Organization holds as a conflict (microsoft-tenant.ts).
      expect(await returned(new ServiceError("conflict", "That tenant is taken."))).toBe(
        "/settings/organization?tenant=taken",
      );
      const unavailable = new ServiceError("refused", "This deployment reads its own tenant.", {
        refusal: { code: "microsoft-tenant-unavailable", message: "Reads its own tenant." },
      });
      expect(await returned(unavailable)).toBe("/settings/organization?tenant=expired");
    } finally {
      finish.mockRestore();
    }
  });
});
