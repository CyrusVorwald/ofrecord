import { createDb } from "@ofrecord/db";
import { databaseUrl, testPoolLimits } from "@ofrecord/db/testing";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { servedDocument } from "./openapi-served.ts";
import { loadProfile } from "./profile.ts";

/** Quality api A-1: the document was rebuilt, 2.4 MB of it, on every anonymous GET. */
describe("the served OpenAPI document", async () => {
  const profile = await loadProfile({ name: "dev", env: {} });
  // The file's own database, though nothing here queries, so the pool never connects.
  const { db, pool } = createDb(databaseUrl() ?? profile.databaseUrl, testPoolLimits);
  afterAll(() => pool.end());
  const { app } = createApp({ profile, db });
  const path = "/api/v1/openapi.json";

  it("answers the document with a strong ETag, and 304 to a request naming it, weak or strong", async () => {
    const first = await app.request(path);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-cache");
    expect(first.headers.get("content-type")).toMatch(/^application\/json/);
    const etag = first.headers.get("etag") ?? "";
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(await first.json()).toMatchObject({ openapi: "3.1.0" });
    for (const named of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
      const again = await app.request(path, { headers: { "if-none-match": named } });
      expect(again.status, named).toBe(304);
      expect(again.headers.get("etag")).toBe(etag);
      expect(await again.text()).toBe("");
    }
    const stale = await app.request(path, { headers: { "if-none-match": '"other"' } });
    expect(stale.status).toBe(200);
    // Compressed, the tag goes out weakened, and naming it back still answers 304.
    const compressed = await app.request(path, { headers: { "accept-encoding": "gzip" } });
    const weak = compressed.headers.get("etag") ?? "";
    expect(weak).toBe(`W/${etag}`);
    const back = await app.request(path, {
      headers: { "accept-encoding": "gzip", "if-none-match": weak },
    });
    expect(back.status).toBe(304);
  });

  it("builds the document once per app", async () => {
    let builds = 0;
    const served = new Hono();
    served.get(
      "/doc",
      servedDocument(() => {
        builds += 1;
        return { openapi: "3.1.0" };
      }),
    );
    expect(builds).toBe(0);
    await served.request("/doc");
    await served.request("/doc");
    expect(builds).toBe(1);
  });
});
