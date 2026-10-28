import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb } from "@ofrecord/db";
import { databaseUrl, testPoolLimits } from "@ofrecord/db/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";

/**
 * Surfaces an adapter serves itself, mounted by the app (app.ts): the local storage adapter's
 * signed URLs work through it, outside the origin check and the body limits, and no surface may
 * take a reserved or malformed path.
 */
/** A pool on the file's own database, though nothing here queries, ended when the test ends. */
const testDb = (fallback: string) => {
  const { db, pool } = createDb(databaseUrl() ?? fallback, testPoolLimits);
  onTestFinished(() => pool.end());
  return db;
};

describe("an adapter's surface through the app", () => {
  it("uploads with a signed URL, downloads with another, and refuses a tampered one", async () => {
    await using temp = await mkdtempDisposable(join(tmpdir(), "ofrecord-app-storage-"));
    const dataDir = temp.path;
    const profile = await loadProfile({
      name: "dev",
      env: { OFRECORD_DATA_DIR: dataDir, OFRECORD_PUBLIC_URL: "http://localhost:3000" },
    });
    const { app } = createApp({ profile, db: testDb(profile.databaseUrl) });
    const upload = await profile.ports.storage.signedUploadUrl({
      key: "org-1/file-1",
      contentType: "text/plain",
      maxSizeBytes: 64,
      ttlSeconds: 60,
    });
    const put = await app.request(upload.url, {
      method: "PUT",
      headers: upload.headers,
      body: "hello from the browser",
    });
    expect(put.status).toBe(204);

    const download = await profile.ports.storage.signedDownloadUrl({
      key: "org-1/file-1",
      ttlSeconds: 60,
      filename: "hello.txt",
    });
    const get = await app.request(download);
    expect(get.status).toBe(200);
    expect(get.headers.get("content-disposition")).toContain("hello.txt");
    expect(await get.text()).toBe("hello from the browser");

    // A download goes out as stored, even as text a browser would take compressed, and an upload
    // is past the form limit, which no surface takes.
    const page = "<p>hello</p>".repeat(6000);
    const pageUpload = await profile.ports.storage.signedUploadUrl({
      key: "org-1/file-2",
      contentType: "text/html",
      maxSizeBytes: page.length,
      ttlSeconds: 60,
    });
    await app.request(pageUpload.url, { method: "PUT", headers: pageUpload.headers, body: page });
    const stored = await app.request(
      await profile.ports.storage.signedDownloadUrl({ key: "org-1/file-2", ttlSeconds: 60 }),
      { headers: { "accept-encoding": "gzip" } },
    );
    expect(stored.status).toBe(200);
    expect(stored.headers.get("content-type")).toMatch(/^text\/html/);
    expect(stored.headers.get("content-encoding")).toBeNull();
    expect(await stored.text()).toBe(page);

    const tampered = await app.request(download.replace(/sig=[0-9a-f]{6}/, "sig=000000"));
    expect(tampered.status).toBe(403);
  });

  it("refuses an adapter surface on a reserved or malformed path", async () => {
    await using temp = await mkdtempDisposable(join(tmpdir(), "ofrecord-profile-"));
    const dataDir = temp.path;
    const profile = await loadProfile({ name: "dev", env: { OFRECORD_DATA_DIR: dataDir } });
    const surface = profile.http[0];
    if (!surface) throw new Error("expected a surface");
    const db = testDb(profile.databaseUrl);
    // Every path the app binds is refused, read from its routes: `/platforms`, `/calendar`,
    // `/accounts` and `/microsoft` were missing from the hand-kept list (A-18). `/assets` and the
    // Teams tab's `/teams` are the web app's.
    for (const path of [
      "/api",
      "/api/v1/files",
      "/healthz",
      "/platforms",
      "/calendar",
      "/accounts",
      "/microsoft",
      "/mcp",
      "/assets",
      "/teams",
      "/",
      "storage",
      "/Storage",
    ] as const) {
      expect(() =>
        createApp({
          profile: { ...profile, http: [{ ...surface, path: path as `/${string}` }] },
          db,
        }),
      ).toThrow(/not allowed/);
    }
    // What the web app never sends to sign-in: every path the app binds, and the surface's own.
    const { serverPaths } = createApp({ profile, db });
    expect(serverPaths).toEqual(
      expect.arrayContaining(["/api", "/auth", "/platforms", "/calendar", surface.path]),
    );
  });
});
