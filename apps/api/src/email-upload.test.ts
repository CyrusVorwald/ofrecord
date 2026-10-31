import type { OutboundEmail, StoragePort } from "@ofrecord/ports";
import { EMAIL_UPLOAD_MAX_BYTES, EVIDENCE_PER_CASE_MAX } from "@ofrecord/schemas/limits";
import { type Person, sql } from "@ofrecord/service/testing";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { UPLOADS_AT_ONCE } from "./at-most.ts";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";
import { pressed } from "./testing/dom.ts";

const MB = 1024 * 1024;
const BOUNDARY = "----ofrecord-upload-test";
const encoder = new TextEncoder();

/**
 * A multipart body as a client streams it, pulled only as the server reads: the text fields, then
 * one file of `size` bytes in 64 KB chunks. `pause` holds the file's bytes after `at` bytes until
 * `until` settles; `fail` errors the body after `at` bytes once `when` settles; `pulled` counts
 * the bytes the server has taken. Its `length` is what the whole body would be, which a post states
 * as a browser does, unless it tests a post that does not.
 */
function multipartBody(options: {
  fields?: [string, string][];
  file?: { field?: string; name: string; type: string; size: number };
  pause?: { at: number; until: Promise<unknown> };
  fail?: { at: number; when: Promise<unknown> };
  pulled?: { bytes: number };
}): ReadableStream<Uint8Array> & { length: number } {
  const { fields = [], file } = options;
  const head = [
    ...fields.map(
      ([name, value]) =>
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    ),
    file
      ? `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${file.field ?? "file"}"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`
      : "",
  ].join("");
  const tail = `${file ? "\r\n" : ""}--${BOUNDARY}--\r\n`;
  const chunk = new Uint8Array(64 * 1024).fill(120);
  async function* parts() {
    yield encoder.encode(head);
    let sent = 0;
    let paused = false;
    while (file && sent < file.size) {
      if (options.pause && !paused && sent >= options.pause.at) {
        paused = true;
        await options.pause.until;
      }
      if (options.fail && sent >= options.fail.at) {
        await options.fail.when;
        throw new Error("The client went away.");
      }
      const n = Math.min(chunk.length, file.size - sent);
      sent += n;
      yield n === chunk.length ? chunk : chunk.subarray(0, n);
    }
    yield encoder.encode(tail);
  }
  const source = parts();
  const length =
    encoder.encode(head).byteLength + (file?.size ?? 0) + encoder.encode(tail).byteLength;
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await source.next();
        if (next.done) controller.close();
        else {
          if (options.pulled) options.pulled.bytes += next.value.byteLength;
          controller.enqueue(next.value);
        }
      },
    },
    { highWaterMark: 0 },
  );
  return Object.assign(stream, { length });
}

/**
 * Emailed uploads read as they arrive (quality api D-9, streamed; docs/api-surface.md, Emailed
 * pages): each file goes to storage as its bytes come, the link checked first, with no length
 * needed, and nothing is kept of a file the post does not add.
 */
describe.skipIf(!hasDatabase())("reading an emailed upload as it arrives", () => {
  let t: TestApp;
  let origin: string;
  let secret: string;
  let caseId: string;
  let storage: StoragePort;
  let put: StoragePort["put"];
  /** Every key a put was asked for in this test. */
  let keys: string[] = [];

  const messageTo = async (match: (m: OutboundEmail) => boolean, person: Person = "approver") => {
    const found = (await t.harness.mailTo(person)).filter(match).at(-1);
    if (!found) throw new Error(`No message to the ${person}.`);
    return found;
  };
  const evidence = async (id = caseId) =>
    (
      await t.harness.sql("admin", (tx) =>
        tx.execute<{ name: string }>(
          sql`SELECT v.original_name AS name FROM evidence e
                JOIN document_versions v ON v.id = e.document_version_id
               WHERE e.case_id = ${id} ORDER BY e.id`,
        ),
      )
    ).rows.map((r) => r.name);
  /** The keys a put was asked for that storage still holds. */
  const kept = async () => {
    const held: string[] = [];
    for (const key of keys) {
      const read = await storage.read(key);
      if (read) {
        await read.cancel();
        held.push(key);
      }
    }
    return held;
  };
  /** Posts a streamed body, its length stated as a browser states it unless `said` is false. */
  const send = (
    body: ReadableStream<Uint8Array> & { length?: number },
    path = "evidence",
    link = secret,
    said = true,
  ) =>
    t.app.request(`/email/${link}/${path}`, {
      method: "POST",
      headers: {
        origin,
        "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        ...(said && body.length !== undefined ? { "content-length": String(body.length) } : {}),
      },
      body,
      duplex: "half",
    } as RequestInit);
  /**
   * Storage's puts, each pulled at its own pace: `pace` runs before each chunk it takes, and `seen`
   * after, with the bytes taken so far and the chunk's own size.
   */
  const spyPuts = (
    pace?: (chunk: Uint8Array) => Promise<void>,
    seen?: (bytes: number, chunk: number) => void,
  ) =>
    vi.spyOn(storage, "put").mockImplementation((key, body, contentType) => {
      keys.push(key);
      if (body instanceof Uint8Array) return put.call(storage, key, body, contentType);
      let bytes = 0;
      const paced = body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, controller) {
            if (pace) await pace(chunk);
            bytes += chunk.byteLength;
            seen?.(bytes, chunk.byteLength);
            controller.enqueue(chunk);
          },
        }),
      );
      return put.call(storage, key, paced, contentType);
    });

  beforeAll(async () => {
    t = await testApp({ harnessClock: true });
    origin = new URL(t.profile.publicUrl).origin;
    storage = t.profile.ports.storage;
    put = storage.put;
    const started = await t.harness.purchaseToApproval({ vendor: "Streamed Upload" });
    caseId = started.case.id;
    await t.harness.decide("approver", caseId, "approval", "Return", { rationale: "Again." });
    await t.harness.drain();
    secret = t.harness.linkIn(await messageTo((m) => m.text.includes("returned"), "requester"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    keys = [];
  });
  afterAll(async () => {
    await t?.close();
  });

  it("stores a file's first bytes before the rest of the body has arrived", async () => {
    const reached = Promise.withResolvers<"storage">();
    spyPuts(undefined, () => reached.resolve("storage"));
    // The client holds the rest of the file until storage has bytes, or gives up after 5 s.
    const gaveUp = new Promise<"body">((resolve) => setTimeout(() => resolve("body"), 5_000));
    const first = Promise.race([reached.promise, gaveUp]);
    const answer = await send(
      multipartBody({
        fields: [["document_type_slug", "quote"]],
        file: { name: "streamed.txt", type: "text/plain", size: 4 * MB },
        pause: { at: MB, until: first },
      }),
    );
    expect(await first).toBe("storage");
    expect(answer.status).toBe(303);
    expect(await evidence()).toContain("streamed.txt");
  });

  it("reads the body no faster than storage takes the file (backpressure)", async () => {
    const pulled = { bytes: 0 };
    let stored = 0;
    let ahead = 0;
    spyPuts(
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 2));
      },
      (bytes, chunk) => {
        // How far the body was read past what storage had taken when this chunk reached it: a
        // body read whole first is all of it.
        ahead = Math.max(ahead, pulled.bytes - (bytes - chunk));
        stored = bytes;
      },
    );
    const answer = await send(
      multipartBody({
        fields: [["document_type_slug", "quote"]],
        file: { name: "paced.txt", type: "text/plain", size: 16 * MB },
        pulled,
      }),
    );
    expect(answer.status).toBe(303);
    expect(stored).toBe(16 * MB);
    expect(ahead).toBeLessThan(2 * MB);
  });

  it("reads a post that does not say its length as it streams, and adds the file", async () => {
    const answer = await send(
      multipartBody({
        fields: [["document_type_slug", "quote"]],
        file: { name: "unsized.txt", type: "text/plain", size: 1024 },
      }),
      "evidence",
      secret,
      false,
    );
    expect(answer.status).toBe(303);
    expect(await evidence()).toContain("unsized.txt");
  });

  it("refuses a file one byte over the limit, said or not, keeping none of it", async () => {
    spyPuts();
    const before = await evidence();
    const file = { name: "over.txt", type: "text/plain", size: EMAIL_UPLOAD_MAX_BYTES + 1 };
    // Unsaid, read as it streams; said, with its length under the request's limit (covering).
    const unsaid = await send(
      multipartBody({ fields: [["document_type_slug", "quote"]], file }),
      "evidence",
      secret,
      false,
    );
    const form = new FormData();
    form.set("document_type_slug", "quote");
    form.set("file", new File([new Uint8Array(file.size)], file.name, { type: file.type }));
    const said = await t.app.request(`/email/${secret}/evidence`, {
      method: "POST",
      headers: { origin },
      body: form,
    });
    for (const answer of [unsaid, said]) {
      expect(answer.status).toBe(413);
      expect(await answer.text()).toContain(">Choose a file up to 32 MB.</p>");
    }
    expect(await kept()).toEqual([]);
    expect(await evidence()).toEqual(before);
  });

  it("adds a file of exactly the limit (covering)", async () => {
    const answer = await send(
      multipartBody({
        fields: [["document_type_slug", "quote"]],
        file: { name: "exactly.txt", type: "text/plain", size: EMAIL_UPLOAD_MAX_BYTES },
      }),
    );
    expect(answer.status).toBe(303);
    expect(await evidence()).toContain("exactly.txt");
  });

  it("keeps a file's name as typed, past ASCII (covering)", async () => {
    const form = new FormData();
    form.set("document_type_slug", "quote");
    form.set("file", new File(["A named quote."], "Résumé – 2026.txt", { type: "text/plain" }));
    const answer = await t.app.request(`/email/${secret}/evidence`, {
      method: "POST",
      headers: { origin },
      body: form,
    });
    expect(answer.status).toBe(303);
    expect(await evidence()).toContain("Résumé – 2026.txt");
  });

  it("refuses a form past its field count or its text's room, adding nothing", async () => {
    spyPuts();
    const before = await evidence();
    const file = { name: "crowded.txt", type: "text/plain", size: 1024 };
    const crowded = await send(
      multipartBody({
        fields: [
          ["document_type_slug", "quote"],
          // One past the most: an id per item a Case may hold, and 200 more.
          ...Array.from({ length: EVIDENCE_PER_CASE_MAX + 201 }, (_, i): [string, string] => [
            "evidence_id",
            `${i}`,
          ]),
        ],
        file,
      }),
    );
    // Covering: 200 KB of text, past what a form's typed fields may hold.
    const wordy = await send(
      multipartBody({
        fields: [
          ["document_type_slug", "quote"],
          ["rationale", "x".repeat(100 * 1024)],
          ["condition_text", "x".repeat(100 * 1024)],
        ],
        file,
      }),
    );
    for (const answer of [crowded, wordy]) {
      expect(answer.status).toBe(413);
      expect(await answer.text()).toContain("Nothing was added.");
    }
    expect(await kept()).toEqual([]);
    expect(await evidence()).toEqual(before);
  });

  it("keeps nothing of a post whose client goes away, and gives its slot back", async () => {
    const before = await evidence();
    for (let i = 0; i < UPLOADS_AT_ONCE; i++) {
      const started = Promise.withResolvers<void>();
      const spied = spyPuts(undefined, () => started.resolve());
      const answer = await send(
        multipartBody({
          fields: [["document_type_slug", "quote"]],
          file: { name: "gone.txt", type: "text/plain", size: 4 * MB },
          fail: { at: MB, when: started.promise },
        }),
      );
      expect(answer.status).toBe(400);
      spied.mockRestore();
    }
    expect(await kept()).toEqual([]);
    expect(await evidence()).toEqual(before);
    // Every slot was given back: the next post is read.
    const next = await send(
      multipartBody({
        fields: [["document_type_slug", "quote"]],
        file: { name: "after.txt", type: "text/plain", size: 1024 },
      }),
    );
    expect(next.status).toBe(303);
  });

  it("answers a body cut off inside a part it skips, and the process goes on", async () => {
    const thrown: unknown[] = [];
    const caught = (error: unknown) => thrown.push(error);
    process.on("uncaughtException", caught);
    try {
      spyPuts();
      const before = await evidence();
      // A part the route does not take, its bytes cut off before the closing boundary: busboy
      // errors the part, which nothing reads.
      const cut = [
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="document_type_slug"\r\n\r\nquote\r\n`,
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="other"; filename="x.txt"\r\n`,
        "Content-Type: text/plain\r\n\r\nThe bytes stop here",
      ].join("");
      const answer = await send(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(cut));
            controller.close();
          },
        }),
        "evidence",
        secret,
        false,
      );
      expect(answer.status).toBe(400);
      expect(await answer.text()).toContain("Nothing was added.");
      // An error thrown past the request would surface by the next turns of the event loop.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(thrown).toEqual([]);
      expect(await kept()).toEqual([]);
      expect(await evidence()).toEqual(before);
    } finally {
      process.off("uncaughtException", caught);
    }
  });

  it("answers a post through a used link without reading its body (covering)", async () => {
    const other = await t.harness.purchaseToApproval({ vendor: "Used Before Upload" });
    await t.harness.drain();
    const used = t.harness.linkIn(await messageTo((m) => m.text.includes("Used Before Upload")));
    await t.harness.decide("approver", other.case.id, "approval", "Approve");
    const pulled = { bytes: 0 };
    const answer = await send(
      multipartBody({
        fields: [["document_type_slug", "quote"]],
        file: { name: "late.txt", type: "text/plain", size: 4 * MB },
        pulled,
      }),
      "evidence",
      used,
    );
    expect([409, 410]).toContain(answer.status);
    expect(pulled.bytes).toBeLessThan(MB);
  });

  it("records a Return with a file chosen, at the limit or past it, keeping none of it (covering)", async () => {
    for (const size of [1024, EMAIL_UPLOAD_MAX_BYTES + 1]) {
      const other = await t.harness.purchaseToApproval({ vendor: `Returned ${size}` });
      await t.harness.drain();
      const link = t.harness.linkIn(await messageTo((m) => m.text.includes(`Returned ${size}`)));
      const page = await (await t.app.request(`/email/${link}`)).text();
      const file = new File([new Uint8Array(size)], "not-taken.txt", { type: "text/plain" });
      // The approver's page has no file field of its own; the file goes as a page's would.
      const sent = pressed(page, "Return", {
        fill: [[/^(Reason|Note)$/, "Not yet."]],
        edit: (entries) => [...entries, ["file", file], ["document_type_slug", "quote"]],
      });
      spyPuts();
      const answer = await t.app.request(sent.action, {
        method: "POST",
        headers: { origin, ...sent.headers },
        body: sent.body,
      });
      expect(answer.status).toBe(303);
      const cookie = answer.headers.get("set-cookie")?.split(";")[0] ?? "";
      const after = await t.app.request(answer.headers.get("location") ?? "", {
        headers: { cookie },
      });
      expect(await after.text()).toContain(">The file you chose was not added</div>");
      expect(await kept()).toEqual([]);
      expect(await evidence(other.case.id)).not.toContain("not-taken.txt");
      vi.restoreAllMocks();
      keys = [];
    }
  });
});
