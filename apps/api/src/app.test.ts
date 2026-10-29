import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { createDb } from "@ofrecord/db";
import { databaseUrl, testPoolLimits } from "@ofrecord/db/testing";
import { API_BODY_LIMIT, FORM_BODY_LIMIT } from "@ofrecord/schemas/limits";
import { afterAll, describe, expect, it } from "vitest";
import { createApp, PERMISSIONS_POLICY } from "./app.ts";
import { contractsDocument } from "./openapi-write.ts";
import { pagePolicy } from "./pages.ts";
import { loadProfile } from "./profile.ts";
import { mountWebApp } from "./web-app.ts";

/** What a current browser sends. */
const browser = { "accept-encoding": "gzip, deflate, br, zstd" };
/** The body as its Content-Encoding says to decode it. */
const decoded = async (response: Response) => {
  const bytes = Buffer.from(await response.arrayBuffer());
  const encoding = response.headers.get("content-encoding");
  if (encoding === "br") return brotliDecompressSync(bytes).toString("utf8");
  if (encoding === "gzip") return gunzipSync(bytes).toString("utf8");
  return bytes.toString("utf8");
};

describe("api", async () => {
  const profile = await loadProfile({ name: "dev", env: {} });
  // The file's own database, though nothing here queries, so the pool never connects.
  const { db, pool } = createDb(databaseUrl() ?? profile.databaseUrl, testPoolLimits);
  afterAll(() => pool.end());
  const { app } = createApp({ profile, db });

  it("answers the health check", async () => {
    const response = await app.request("/healthz");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, profile: "dev" });
  });

  it("refuses a body over the limit on /api, /auth, and the web app with the error envelope, after the origin check", async () => {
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
    expect(await signIn.json()).toMatchObject({
      error: { code: "too_large", message: "The request is larger than 64 KB." },
    });
    // The web app's paths take the form limit and the origin check, as /auth does.
    const web = { "content-type": "application/x-www-form-urlencoded", origin };
    const posted = await app.request("/_serverFn/x", {
      method: "POST",
      headers: { ...web, "content-length": String(form.length) },
      body: form,
    });
    expect(posted.status).toBe(413);
    const elsewhere = { ...web, origin: "https://elsewhere.example" };
    expect(
      (await app.request("/_serverFn/x", { method: "POST", headers: elsewhere, body: "a=1" }))
        .status,
    ).toBe(403);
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

  it("sends every response with nosniff, a same-origin referrer, and a request id of its own, and the server's pages and redirects never stored", async () => {
    for (const path of ["/healthz", "/api/v1/openapi.json", "/api/nope"]) {
      const response = await app.request(path, {
        headers: { "x-request-id": "chosen-by-the-client" },
      });
      expect(response.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(response.headers.get("referrer-policy"), path).toBe("same-origin");
      expect(response.headers.get("x-request-id"), path).toMatch(/^[0-9a-f-]{36}$/);
      // OWASP's secure headers (the ZAP baseline): no device or payment feature, and no other
      // site may load a response as its own resource.
      expect(response.headers.get("permissions-policy"), path).toBe(PERMISSIONS_POLICY);
      expect(response.headers.get("permissions-policy"), path).toContain("camera=()");
      expect(response.headers.get("cross-origin-resource-policy"), path).toBe("same-origin");
    }
    // Sign-out with no session is a redirect home, sent as the pages are.
    const origin = new URL(profile.publicUrl).origin;
    const redirect = await app.request("/auth/sign-out", { method: "POST", headers: { origin } });
    expect(redirect.status).toBe(303);
    expect(Object.fromEntries(redirect.headers)).toMatchObject({
      "cache-control": "no-store",
      "content-security-policy": pagePolicy,
      "referrer-policy": "same-origin",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    });
  });

  it("serves the OpenAPI document its operations' contracts make", async () => {
    const response = await app.request("/api/v1/openapi.json");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(JSON.parse(JSON.stringify(contractsDocument())));
  });

  it("refuses a request another site's page started on /api, navigations included, before any handler (runtime R4-4)", async () => {
    const path = "/api/v1/openapi.json";
    for (const headers of [
      { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" },
      {
        "sec-fetch-site": "cross-site",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
      { "sec-fetch-site": "same-site", "sec-fetch-mode": "cors" },
    ]) {
      const response = await app.request(path, { headers });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: "forbidden", message: "Requests from other sites are refused." },
      });
    }
    for (const headers of [{ "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, {}])
      expect((await app.request(path, { headers })).status).toBe(200);
  });

  // RFC 9110, 15.5.6: a method the path does not take is 405 with the methods it does in `Allow`.
  it("answers a method no operation binds on a known path with 405 and the methods it takes", async () => {
    const origin = new URL(profile.publicUrl).origin;
    for (const [method, path, allow] of [
      ["DELETE", "/api/v1/whoami", "GET, HEAD"],
      ["PATCH", "/api/v1/whoami", "GET, HEAD"],
      ["PUT", "/api/v1/comments", "GET, HEAD, POST"],
      ["PUT", `/api/v1/projects/${"0".repeat(8)}/cases`, "GET, HEAD, POST"],
    ] as const) {
      const response = await app.request(path, {
        method,
        headers: { origin, "content-type": "application/json" },
      });
      expect(response.status, `${method} ${path}`).toBe(405);
      expect(response.headers.get("allow"), `${method} ${path}`).toBe(allow);
      const body = (await response.json()) as { error: Record<string, unknown> };
      expect(body.error).toMatchObject({
        code: "method_not_allowed",
        message: `This address takes ${allow === "GET, HEAD" ? "GET or HEAD" : "GET, HEAD, or POST"}.`,
      });
    }
  });

  it("answers an unknown path under /api with the JSON error envelope", async () => {
    const origin = new URL(profile.publicUrl).origin;
    for (const [method, path] of [
      ["GET", "/api/nope"],
      ["POST", "/api/v1/nope"],
      ["GET", "/api"],
      ["PATCH", "/api/v1/nope"],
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
        ...browser,
        origin: "https://elsewhere.example",
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "outcome=Approve",
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("content-encoding")).toBe("br");
    expect(response.headers.get("vary")).toMatch(/accept-encoding/i);
    expect(await decoded(response)).toContain("Nothing was recorded");
    // Without the header, the same answer goes out as it is.
    const plain = await app.request("/api/v1/openapi.json");
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(plain.headers.get("vary")).toMatch(/accept-encoding/i);
  });

  it("answers Brotli where the request accepts it, else gzip, by its q-values (runtime R4-1)", async () => {
    const path = "/api/v1/openapi.json";
    for (const [accepted, sent] of [
      ["gzip, deflate, br, zstd", "br"],
      ["gzip, deflate", "gzip"],
      ["br;q=0, gzip", "gzip"],
      ["gzip;q=0.5, br;q=0.8", "br"],
      ["br;q=0.1, gzip;q=0.9", "gzip"],
      ["*", "br"],
      ["identity", null],
    ] as const) {
      const response = await app.request(path, { headers: { "accept-encoding": accepted } });
      expect(response.headers.get("content-encoding"), accepted).toBe(sent);
      expect(response.headers.get("vary")).toMatch(/accept-encoding/i);
      expect(JSON.parse(await decoded(response))).toMatchObject({ openapi: "3.1.0" });
    }
    const head = await app.request(path, { method: "HEAD", headers: browser });
    expect(head.headers.get("content-encoding")).toBeNull();
  });

  it("sends the web app's built and rendered responses with every header, and never compresses a rendered page", async () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "ofrecord-web-"));
    const root = dir.path;
    writeFileSync(join(root, "robots.txt"), "User-agent: *\n");
    const web = createApp({ profile, db });
    // A rendered page streams its HTML and the router's data in chunks, which a compressor holds.
    const page = "<!doctype html><p>Cases</p>".padEnd(4096, " ");
    mountWebApp(web.app, {
      root,
      start: { fetch: () => new Response(page, { headers: { "content-type": "text/html" } }) },
      service: web.service,
      publicUrl: profile.publicUrl,
    });
    const rendered = await web.app.request("/_serverFn/cases", { headers: browser });
    expect(rendered.headers.get("content-type")).toMatch(/^text\/html/);
    expect(rendered.headers.get("content-encoding")).toBeNull();
    expect(await rendered.text()).toBe(page);
    for (const response of [rendered, await web.app.request("/robots.txt")]) {
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("referrer-policy")).toBe("same-origin");
      expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    }
  });
});
