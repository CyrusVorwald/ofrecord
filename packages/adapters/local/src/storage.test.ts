import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Clock, isPortError, type StoragePort } from "@ofrecord/ports";
import { collect, storageContract, streamOf, utf8 } from "@ofrecord/ports/testing";
import { describe, expect, it, onTestFinished } from "vitest";
import { localStorage } from "./storage.ts";

const fakeClock = (start = Date.UTC(2026, 0, 1)): Clock & { advance(ms: number): void } => {
  let t = start;
  return { now: () => new Date(t), advance: (ms) => (t += ms) };
};

async function make(clock: Clock = fakeClock()) {
  const root = await mkdtemp(join(tmpdir(), "ofrecord-storage-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return localStorage({
    root,
    publicBaseUrl: "http://localhost:3000/",
    secret: "test-secret",
    clock,
  });
}

storageContract("local", () => make({ now: () => new Date() }));

const put = (
  storage: StoragePort,
  url: string,
  body: Uint8Array | ReadableStream<Uint8Array>,
  headers: Record<string, string>,
) =>
  storage.http?.fetch(
    new Request(url, { method: "PUT", body, headers, duplex: "half" } as RequestInit),
  ) as Promise<Response>;

describe("local storage over http", () => {
  it("accepts a signed upload once, refuses a second, and serves a signed download", async () => {
    const clock = fakeClock();
    const storage = await make(clock);
    const upload = await storage.signedUploadUrl({
      key: "org/file",
      contentType: "text/plain",
      maxSizeBytes: 100,
      ttlSeconds: 60,
    });
    expect(upload.url.startsWith("http://localhost:3000/storage/org/file?")).toBe(true);
    const ok = await put(storage, upload.url, utf8("hello"), upload.headers);
    expect(ok.status).toBe(204);
    expect(await storage.head("org/file")).toEqual({ sizeBytes: 5, contentType: "text/plain" });
    const again = await put(storage, upload.url, utf8("other"), upload.headers);
    expect(again.status).toBe(409);
    expect(await storage.head("org/file")).toEqual({ sizeBytes: 5, contentType: "text/plain" });

    const download = await storage.signedDownloadUrl({
      key: "org/file",
      ttlSeconds: 60,
      filename: "héllo world.txt",
    });
    const got = await storage.http?.fetch(new Request(download));
    expect(got?.status).toBe(200);
    expect(got?.headers.get("content-type")).toBe("text/plain");
    expect(got?.headers.get("content-length")).toBe("5");
    expect(got?.headers.get("content-disposition")).toBe(
      `attachment; filename="h_llo world.txt"; filename*=UTF-8''h%C3%A9llo%20world.txt`,
    );
    expect(got?.headers.get("content-security-policy")).toBe("sandbox");
    expect(got?.headers.get("cache-control")).toBe("private, no-store");
    expect(got?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await got?.text()).toBe("hello");

    // Without a filename the download is still an attachment, named after the key.
    await storage.put("org/page", utf8("<script>alert(1)</script>"), "text/html");
    const plain = await storage.signedDownloadUrl({ key: "org/page", ttlSeconds: 60 });
    const page = await storage.http?.fetch(new Request(plain));
    expect(page?.headers.get("content-disposition")).toBe(
      `attachment; filename="page"; filename*=UTF-8''page`,
    );
    expect(page?.headers.get("content-security-policy")).toBe("sandbox");
    for (const [filename, disposition] of [
      [
        "it's (1)*.pdf",
        `attachment; filename="it's (1)*.pdf"; filename*=UTF-8''it%27s%20%281%29%2A.pdf`,
      ],
      ['a"b\\c.txt', `attachment; filename="a_b_c.txt"; filename*=UTF-8''a%22b%5Cc.txt`],
    ] as const) {
      const odd = await storage.signedDownloadUrl({ key: "org/page", ttlSeconds: 60, filename });
      const answer = await storage.http?.fetch(new Request(odd));
      expect(answer?.headers.get("content-disposition")).toBe(disposition);
    }

    const head = await storage.http?.fetch(new Request(download, { method: "HEAD" }));
    expect(head?.status).toBe(200);
    expect(head?.headers.get("content-length")).toBe("5");
  });

  it("refuses a tampered signature, another key, an expired link, and a missing object", async () => {
    const clock = fakeClock();
    const storage = await make(clock);
    const upload = await storage.signedUploadUrl({
      key: "org/a",
      contentType: "text/plain",
      maxSizeBytes: 100,
      ttlSeconds: 60,
    });
    const tampered = upload.url.replace(/sig=([0-9a-f]{4})/, "sig=0000");
    expect((await put(storage, tampered, utf8("x"), upload.headers)).status).toBe(403);
    const otherKey = upload.url.replace("/org/a?", "/org/b?");
    expect((await put(storage, otherKey, utf8("x"), upload.headers)).status).toBe(403);
    const biggerMax = upload.url.replace("max=100", "max=1000");
    expect((await put(storage, biggerMax, utf8("x"), upload.headers)).status).toBe(403);
    const later = upload.url.replace(/exp=(\d+)/, (_, exp) => `exp=${Number(exp) + 60}`);
    expect((await put(storage, later, utf8("x"), upload.headers)).status).toBe(403);
    const html = upload.url.replace("ct=text%2Fplain", "ct=text%2Fhtml");
    expect((await put(storage, html, utf8("x"), { "Content-Type": "text/html" })).status).toBe(403);

    const download = await storage.signedDownloadUrl({ key: "org/a", ttlSeconds: 60 });
    expect((await storage.http?.fetch(new Request(download)))?.status).toBe(404);
    const named = await storage.signedDownloadUrl({
      key: "org/a",
      ttlSeconds: 60,
      filename: "a.txt",
    });
    const renamed = named.replace("name=a.txt", "name=b.txt");
    expect((await storage.http?.fetch(new Request(renamed)))?.status).toBe(403);
    clock.advance(61_000);
    expect((await put(storage, upload.url, utf8("x"), upload.headers)).status).toBe(403);
    expect((await storage.http?.fetch(new Request(download)))?.status).toBe(403);
  });

  it("stores one of two uploads that use one link at the same time and refuses the other", async () => {
    const storage = await make();
    const upload = await storage.signedUploadUrl({
      key: "org/race",
      contentType: "text/plain",
      maxSizeBytes: 100,
      ttlSeconds: 60,
    });
    const bodies = ["one", "two"];
    const answers = await Promise.all(
      bodies.map((body) => put(storage, upload.url, utf8(body), upload.headers)),
    );
    expect(answers.map((a) => a.status).sort()).toEqual([204, 409]);
    const stored = await collect((await storage.read("org/race")) as ReadableStream<Uint8Array>);
    expect(stored).toEqual(utf8(bodies[answers.findIndex((a) => a.status === 204)] ?? ""));
  });

  it("refuses the wrong content type and an oversized body", async () => {
    const storage = await make();
    const upload = await storage.signedUploadUrl({
      key: "org/big",
      contentType: "application/pdf",
      maxSizeBytes: 10,
      ttlSeconds: 60,
    });
    expect(
      (await put(storage, upload.url, utf8("x"), { "Content-Type": "text/plain" })).status,
    ).toBe(415);
    const declared = await put(storage, upload.url, new Uint8Array(11), upload.headers);
    expect(declared.status).toBe(413);
    const streamed = await put(
      storage,
      upload.url,
      streamOf(new Uint8Array(50), 8),
      upload.headers,
    );
    expect(streamed.status).toBe(413);
    expect(await storage.head("org/big")).toBeNull();
    const fits = await put(storage, upload.url, streamOf(new Uint8Array(10), 3), upload.headers);
    expect(fits.status).toBe(204);
    expect(await collect((await storage.read("org/big")) as ReadableStream<Uint8Array>)).toEqual(
      new Uint8Array(10),
    );
  });

  it("refuses a content type that could run into the next signed part", async () => {
    const storage = await make();
    for (const contentType of ["text/plain\n1", "text", 'text/plain; charset="a\nb"', ""]) {
      await expect(
        storage.signedUploadUrl({ key: "org/x", contentType, maxSizeBytes: 5, ttlSeconds: 60 }),
      ).rejects.toSatisfy((e) => isPortError(e, "invalid_input"));
      await expect(storage.put("org/x", utf8("x"), contentType)).rejects.toSatisfy((e) =>
        isPortError(e, "invalid_input"),
      );
    }
    const ok = await storage.signedUploadUrl({
      key: "org/x",
      contentType: 'text/plain; charset="utf-8"',
      maxSizeBytes: 5,
      ttlSeconds: 60,
    });
    // Moving digits between the size and the content type does not verify.
    const shifted = ok.url.replace("max=5", "max=99%0A5");
    expect((await put(storage, shifted, utf8("xxxxxxx"), ok.headers)).status).toBe(403);
  });

  it("requires an origin as the public URL", () => {
    expect(() =>
      localStorage({
        root: "/tmp/x",
        publicBaseUrl: "http://localhost:3000/app",
        secret: "s",
        clock: fakeClock(),
      }),
    ).toThrow(/origin/);
  });

  it("answers outside its mount point, to bad encoding, and with other methods", async () => {
    const storage = await make();
    const http = storage.http as NonNullable<StoragePort["http"]>;
    expect(http.path).toBe("/storage");
    expect((await http.fetch(new Request("http://localhost:3000/other/x"))).status).toBe(404);
    expect(
      (await http.fetch(new Request("http://localhost:3000/storage/o/%E0%A4%A?exp=1&sig=a")))
        .status,
    ).toBe(400);
    expect(
      (await http.fetch(new Request("http://localhost:3000/storage/..%2Fx?exp=1&sig=a"))).status,
    ).toBe(400);
    expect(
      (
        await http.fetch(
          new Request("http://localhost:3000/storage/org/x?exp=99999999999&sig=a", {
            method: "DELETE",
          }),
        )
      ).status,
    ).toBe(405);
  });
});
