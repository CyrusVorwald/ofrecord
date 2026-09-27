import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb } from "@ofrecord/db";
import { describe, expect, it } from "vitest";
import { API_BODY_LIMIT, createApp, FORM_BODY_LIMIT } from "./app.ts";
import { loadProfile } from "./profile.ts";
import { mountWebApp } from "./web-app.ts";

const gzip = { "accept-encoding": "gzip, deflate, br" };
const gunzip = (response: Response) =>
  new Response(response.body?.pipeThrough(new DecompressionStream("gzip"))).text();

describe("api", async () => {
  const profile = await loadProfile({ name: "dev", env: {} });
  // Nothing here queries, so the pool never connects.
  const { app } = createApp({ profile, db: createDb(profile.databaseUrl).db });

  it("answers the health check", async () => {
    const response = await app.request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, profile: "dev" });
  });

  it("refuses a body over the limit on /api and /auth with the error envelope, after the origin check", async () => {
    const origin = new URL(profile.publicUrl).origin;
    const huge = "x".repeat(API_BODY_LIMIT + 1);
    const response = await app.request("/api/v1/documents", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "content-length": String(huge.length),
      },
      body: huge,
    });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      error: { code: "too_large", message: "The request is larger than 4 MB." },
    });
    const form = `a=${"x".repeat(FORM_BODY_LIMIT)}`;
    const signIn = await app.request("/auth/sign-out", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin,
        "content-length": String(form.length),
      },
      body: form,
    });
    expect(signIn.status).toBe(413);
    expect(await signIn.json()).toMatchObject({ error: { code: "too_large" } });
    // A cross-site form post is refused as that, whatever its size.
    const crossSite = await app.request("/api/v1/documents", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://elsewhere.example",
      },
      body: huge,
    });
    expect(crossSite.status).toBe(403);
  });

  it("serves an OpenAPI document", async () => {
    const response = await app.request("/api/v1/openapi.json");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ openapi: "3.1.0" });
  });

  it("answers an unknown path under /api, or a method no operation binds, with the JSON error envelope", async () => {
    const origin = new URL(profile.publicUrl).origin;
    for (const [method, path] of [
      ["GET", "/api/nope"],
      ["POST", "/api/v1/nope"],
      ["GET", "/api"],
      ["DELETE", "/api/v1/whoami"],
    ] as const) {
      const response = await app.request(path, {
        method,
        headers: { origin, "content-type": "application/json" },
      });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(response.headers.get("content-type")).toContain("application/json");
      const body = (await response.json()) as { error: Record<string, unknown> };
      expect(body.error).toMatchObject({
        code: "not_found",
        message: "There is nothing at this address.",
      });
      expect(body.error.request_id).toBe(response.headers.get("x-request-id"));
    }
  });

  it("compresses a page for a browser that accepts it", async () => {
    // A cross-site post is refused with a page before anything reads the database.
    const response = await app.request(`/email/${"x".repeat(43)}/decide`, {
      method: "POST",
      headers: {
        ...gzip,
        origin: "https://elsewhere.example",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "outcome=Approve",
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("content-encoding")).toBe("gzip");
    expect(response.headers.get("vary")).toMatch(/accept-encoding/i);
    expect(await gunzip(response)).toContain("Nothing was recorded");
    // Without the header, the same answer goes out as it is.
    const plain = await app.request("/api/v1/openapi.json");
    expect(plain.headers.get("content-encoding")).toBeNull();
    const json = await app.request("/api/v1/openapi.json", { headers: gzip });
    expect(json.headers.get("content-encoding")).toBe("gzip");
    expect(JSON.parse(await gunzip(json))).toMatchObject({ openapi: "3.1.0" });
  });

  it("compresses the web app's built files and never its rendered pages", async () => {
    const root = mkdtempSync(join(tmpdir(), "ofrecord-web-"));
    try {
      mkdirSync(join(root, "assets"));
      const files = { "app-1.js": "console.log(1);", "app-1.css": "a{}", "logo.svg": "<svg/>" };
      for (const [name, text] of Object.entries(files)) {
        writeFileSync(join(root, "assets", name), text.padEnd(4096, " "));
      }
      const web = createApp({ profile, db: createDb(profile.databaseUrl).db });
      // A rendered page streams its HTML and the router's data in chunks, which a compressor holds.
      const page = "<!doctype html><p>Cases</p>".padEnd(4096, " ");
      mountWebApp(web.app, {
        root,
        start: { fetch: () => new Response(page, { headers: { "content-type": "text/html" } }) },
        service: web.service,
        publicUrl: profile.publicUrl,
      });
      for (const name of Object.keys(files)) {
        const response = await web.app.request(`/assets/${name}`, { headers: gzip });
        expect(response.headers.get("content-encoding"), name).toBe("gzip");
        expect(response.headers.get("vary"), name).toMatch(/accept-encoding/i);
      }
      const rendered = await web.app.request("/_serverFn/cases", { headers: gzip });
      expect(rendered.headers.get("content-type")).toMatch(/^text\/html/);
      expect(rendered.headers.get("content-encoding")).toBeNull();
      expect(await rendered.text()).toBe(page);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
