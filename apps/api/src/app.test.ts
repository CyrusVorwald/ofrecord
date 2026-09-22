import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";

describe("api", async () => {
  const app = createApp(await loadProfile({ name: "dev", env: {} }));

  it("answers the health check", async () => {
    const response = await app.request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, profile: "dev" });
  });

  it("serves an OpenAPI document", async () => {
    const response = await app.request("/api/v1/openapi.json");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ openapi: "3.1.0" });
  });
});
