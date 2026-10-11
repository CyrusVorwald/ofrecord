import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

type Failure = {
  error: { code: string; message: string };
  issues?: { path: (string | number)[]; message: string }[];
};

/** ADR 0019's first slice at the REST surface: strict input, the API version, and `get-meta`. */
describe.skipIf(!hasDatabase())("API versions and strict input", () => {
  let t: TestApp;
  let projectId: string;
  beforeAll(async () => {
    t = await testApp();
    projectId = (await t.harness.installPurchaseRequest()).projectId;
  });
  afterAll(async () => {
    await t.close();
  });

  it("refuses decide with a misspelled on_behalf_of rather than record the caller's own act", async () => {
    const started = await t.harness.startPurchase({ amount: "100", vendor: "Strict" });
    const versionOf = async () => {
      const read = await t.app.request(`/api/v1/projects/${projectId}/cases/${started.case.id}`, {
        headers: { cookie: await t.cookieFor("admin") },
      });
      return ((await read.json()) as { version: number }).version;
    };
    const before = await versionOf();
    const response = await t.app.request(
      `/api/v1/projects/${projectId}/cases/${started.case.id}/decide`,
      {
        method: "POST",
        headers: await t.headersFor("reviewer"),
        body: JSON.stringify({
          requirement_id: "budget",
          outcome: "Approve",
          on_behalf_ofx: t.harness.people.approver.id,
        }),
      },
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as Failure;
    expect(body.error).toMatchObject({
      code: "invalid",
      message: "This request has a field OfRecord does not accept: on_behalf_ofx.",
    });
    expect(body.issues).toEqual([
      { path: ["on_behalf_ofx"], message: "OfRecord does not know this field." },
    ]);
    expect(await versionOf()).toBe(before);
  });

  it("refuses a query field a read does not take", async () => {
    const response = await t.app.request(`/api/v1/projects/${projectId}/cases?overdue_x=true`, {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as Failure).issues).toEqual([
      { path: ["overdue_x"], message: "OfRecord does not know this field." },
    ]);
  });

  it("echoes the API version and the build on a success and on an error", async () => {
    const ok = await t.app.request("/api/v1/whoami", {
      headers: { cookie: await t.cookieFor("requester") },
    });
    expect(ok.headers.get("ofrecord-api-version")).toBe("2026-10-11");
    expect(ok.headers.get("ofrecord-release")).toBe("development");
    const anonymous = await t.app.request("/api/v1/whoami");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("ofrecord-api-version")).toBe("2026-10-11");
    const nowhere = await t.app.request("/api/v1/nowhere");
    expect(nowhere.status).toBe(404);
    expect(nowhere.headers.get("ofrecord-release")).toBe("development");
  });

  it("serves exactly the API version named, and refuses one it does not serve", async () => {
    const cookie = await t.cookieFor("requester");
    const named = await t.app.request("/api/v1/whoami", {
      headers: { cookie, "OfRecord-Api-Version": "2026-10-11" },
    });
    expect(named.status).toBe(200);
    for (const [asked, message] of [
      [
        "2099-01-01",
        "API version 2099-01-01 is newer than this deployment. This deployment serves API version 2026-10-11.",
      ],
      [
        "2026-01-01",
        "2026-01-01 is not an API version. This deployment serves API version 2026-10-11.",
      ],
      ["v2", "v2 is not an API version. This deployment serves API version 2026-10-11."],
    ] as const) {
      const response = await t.app.request("/api/v1/whoami", {
        headers: { cookie, "OfRecord-Api-Version": asked },
      });
      expect(response.status, asked).toBe(400);
      expect(((await response.json()) as Failure).error).toEqual(
        expect.objectContaining({ code: "unsupported_api_version", message }),
      );
      expect(response.headers.get("ofrecord-api-version")).toBe("2026-10-11");
    }
  });

  it("says what the deployment serves to any signed-in caller", async () => {
    const response = await t.app.request("/api/v1/meta", {
      headers: { cookie: await t.cookieFor("requester") },
    });
    expect(response.status).toBe(200);
    const meta = (await response.json()) as {
      release: string;
      api_versions: { served: { version: string }[]; newest: string; oldest: string };
      operations: { name: string; since: string; deprecation: unknown }[];
      features: Record<string, boolean>;
      toolsets: unknown[];
    };
    expect(meta.release).toBe("development");
    expect(meta.api_versions).toEqual({
      served: [{ version: "2026-10-11", breaking: false }],
      newest: "2026-10-11",
      oldest: "2026-10-11",
    });
    expect(meta.operations).toContainEqual({
      name: "decide",
      since: "2026-10-11",
      deprecation: null,
    });
    expect(meta.operations).toContainEqual({
      name: "get-meta",
      since: "2026-10-11",
      deprecation: null,
    });
    expect(meta.features).toMatchObject({ webhooks: false, mcp: false, inbound_mail: false });
    expect(meta.toolsets).toEqual([]);
  });
});
