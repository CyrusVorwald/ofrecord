import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

type Failure = {
  error: { code: string; message: string };
  issues?: { path: (string | number)[]; message: string; code?: string }[];
};

/** ADR 0015's first slice at the REST surface: strict input, the API version, and `get-meta`. */
describe.skipIf(!hasDatabase())("API versions and strict input", () => {
  let t: TestApp;
  let projectId: string;
  beforeAll(async () => {
    t = await testApp();
    projectId = (await t.harness.installPurchaseRequest()).projectId;
  });
  afterAll(async () => {
    await t?.close();
  });

  it("echoes the API version and the release on a failure app.onError answers (A-20)", async () => {
    const failed = vi.spyOn(t.service, "execute").mockRejectedValueOnce(new Error("boom"));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await t.app.request(`/api/v1/projects/${projectId}/cases`, {
        headers: await t.headersFor("admin", { "ofrecord-api-version": "2026-10-11" }),
      });
      expect(response.status).toBe(500);
      expect(response.headers.get("ofrecord-api-version")).toBe("2026-10-11");
      expect(response.headers.get("ofrecord-release")).toBeTruthy();
    } finally {
      failed.mockRestore();
      quiet.mockRestore();
    }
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
      message:
        "This request has a field OfRecord does not accept: on_behalf_ofx. Did you mean on_behalf_of?",
    });
    expect(body.issues).toEqual([
      {
        path: ["on_behalf_ofx"],
        message: "OfRecord does not know this field. Did you mean on_behalf_of?",
        code: "unknown_field",
      },
    ]);
    expect(await versionOf()).toBe(before);
  });

  it("refuses a query field a read does not take", async () => {
    const response = await t.app.request(`/api/v1/projects/${projectId}/cases?overdue_x=true`, {
      headers: { cookie: await t.cookieFor("admin") },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as Failure).issues).toEqual([
      {
        path: ["overdue_x"],
        message: "OfRecord does not know this field. Did you mean overdue?",
        code: "unknown_field",
      },
    ]);
  });

  it("refuses a query field on a write, and a body field the address says otherwise", async () => {
    const started = await t.harness.submittedPurchase();
    const decide = `/api/v1/projects/${projectId}/cases/${started.id}/decide`;
    const body = { requirement_id: "budget", outcome: "Approve" };
    const queried = await t.app.request(`${decide}?on_behalf_of=x`, {
      method: "POST",
      headers: await t.headersFor("reviewer"),
      body: JSON.stringify(body),
    });
    expect(queried.status).toBe(400);
    const refused = (await queried.json()) as Failure;
    expect(refused.error.message).toBe(
      "This request has a field OfRecord does not accept: on_behalf_of.",
    );
    expect(refused.issues).toEqual([
      {
        path: ["on_behalf_of"],
        message: "OfRecord does not know this field.",
        code: "unknown_field",
      },
    ]);
    const clashing = await t.app.request(decide, {
      method: "POST",
      headers: await t.headersFor("reviewer"),
      body: JSON.stringify({ ...body, case_id: "0190a000-0000-7000-8000-000000000000" }),
    });
    expect(clashing.status).toBe(400);
    expect(((await clashing.json()) as Failure).issues).toEqual([
      {
        path: ["case_id"],
        message: "This field is in the address too, with another value. Send it once.",
        code: "invalid_value",
      },
    ]);
  });

  it("codes each problem with a missing or wrong value", async () => {
    const response = await t.app.request(`/api/v1/projects/${projectId}/views`, {
      method: "POST",
      headers: await t.headersFor("admin"),
      body: JSON.stringify({ name: 7 }),
    });
    expect(response.status).toBe(400);
    const codes = ((await response.json()) as Failure).issues?.map((i) => i.code);
    expect(codes).toContain("invalid_value");
    expect(codes).toContain("missing_field");
  });

  it("echoes the API version and the build on a success and on an error", async () => {
    const ok = await t.app.request("/api/v1/whoami", {
      headers: { cookie: await t.cookieFor("requester") },
    });
    expect(ok.headers.get("ofrecord-api-version")).toBe("2026-10-21");
    expect(ok.headers.get("ofrecord-release")).toBe("development");
    const anonymous = await t.app.request("/api/v1/whoami");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("ofrecord-api-version")).toBe("2026-10-21");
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
        "API version 2099-01-01 is newer than this deployment. This deployment serves API versions 2026-10-11 to 2026-10-21.",
      ],
      [
        "2026-01-01",
        "2026-01-01 is not an API version. This deployment serves API versions 2026-10-11 to 2026-10-21.",
      ],
      [
        "v2",
        "v2 is not an API version. This deployment serves API versions 2026-10-11 to 2026-10-21.",
      ],
    ] as const) {
      const response = await t.app.request("/api/v1/whoami", {
        headers: { cookie, "OfRecord-Api-Version": asked },
      });
      expect(response.status, asked).toBe(400);
      expect(((await response.json()) as Failure).error).toEqual(
        expect.objectContaining({ code: "unsupported_api_version", message }),
      );
      expect(response.headers.get("ofrecord-api-version")).toBe("2026-10-21");
    }
  });

  it("says what the deployment serves to anyone before sign-in, the same body with no meta", async () => {
    const anonymous = await t.app.request("/api/v1/meta");
    expect(anonymous.status).toBe(200);
    const open = (await anonymous.json()) as Record<string, unknown>;
    expect(open.meta).toBeUndefined();
    expect(open.api_versions).toMatchObject({ newest: "2026-10-21" });
    const signedIn = await t.app.request("/api/v1/meta", {
      headers: { cookie: await t.cookieFor("requester") },
    });
    const { meta: _meta, ...body } = (await signedIn.json()) as Record<string, unknown> & {
      features: Record<string, boolean>;
    };
    // The same body, but that MCP waits on the caller's organization allowing a client.
    expect((open as { features: Record<string, boolean> }).features.mcp).toBe(true);
    expect(open).toEqual({ ...body, features: { ...body.features, mcp: true } });
    // Every other operation still needs a session.
    expect((await t.app.request("/api/v1/whoami")).status).toBe(401);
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
      served: [
        { version: "2026-10-11", breaking: false },
        { version: "2026-10-21", breaking: true },
      ],
      newest: "2026-10-21",
      oldest: "2026-10-11",
    });
    expect(meta.operations).toContainEqual({
      name: "decide",
      since: "2026-10-11",
      deprecation: null,
    });
    expect(meta.operations).toContainEqual({
      name: "search-cases",
      since: "2026-10-21",
      deprecation: null,
    });
    expect(meta.operations).toContainEqual({
      name: "get-meta",
      since: "2026-10-11",
      deprecation: null,
    });
    // The dev profile serves MCP, but no client of this organization is allowed yet; webhooks are built.
    expect(meta.features).toMatchObject({ webhooks: true, mcp: false, inbound_mail: false });
    expect(meta.toolsets).toContainEqual(
      expect.objectContaining({
        name: "cases",
        operations: expect.arrayContaining(["decide", "list-cases"]),
      }),
    );
  });
});
