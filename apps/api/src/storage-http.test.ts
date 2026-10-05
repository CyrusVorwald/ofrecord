import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb } from "@ofrecord/db";
import { describe, expect, it, onTestFinished } from "vitest";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";

describe("signed storage URLs through the app", () => {
  it("uploads with a signed URL, downloads with another, and refuses a tampered one", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "ofrecord-app-storage-"));
    onTestFinished(() => rm(dataDir, { recursive: true, force: true }));
    const profile = await loadProfile({
      name: "dev",
      env: { OFRECORD_DATA_DIR: dataDir, OFRECORD_PUBLIC_URL: "http://localhost:3000" },
    });
    const { app } = createApp({ profile, db: createDb(profile.databaseUrl).db });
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
    expect(await profile.ports.storage.head("org-1/file-1")).toEqual({
      sizeBytes: 22,
      contentType: "text/plain",
    });

    const download = await profile.ports.storage.signedDownloadUrl({
      key: "org-1/file-1",
      ttlSeconds: 60,
      filename: "hello.txt",
    });
    const get = await app.request(download);
    expect(get.status).toBe(200);
    expect(get.headers.get("content-disposition")).toContain("hello.txt");
    expect(await get.text()).toBe("hello from the browser");

    // A download goes out as stored, even as text a browser would take compressed.
    const page = "<p>hello</p>".repeat(200);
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
    expect((await app.request("/healthz")).status).toBe(200);
  });
});
