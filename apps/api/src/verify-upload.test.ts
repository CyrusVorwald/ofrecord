import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { UPLOADS_AT_ONCE } from "./at-most.ts";
import { boundaryOf, hashFirstPart, oneOfFew } from "./verify-upload.ts";

const BOUNDARY = "----ofrecord7MA4YWxkTrZu0gW";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** A multipart body with one file part holding `file`, cut into chunks of `size` bytes. */
function body(file: string, size: number): ReadableStream<Uint8Array> {
  const whole = Buffer.from(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="package"; filename="package.json"\r\nContent-Type: application/json\r\n\r\n${file}\r\n--${BOUNDARY}--\r\n`,
  );
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= whole.length) return controller.close();
      controller.enqueue(new Uint8Array(whole.subarray(at, at + size)));
      at += size;
    },
  });
}

describe("hashing a chosen package.json as it arrives (review S4)", () => {
  const file = JSON.stringify({ cases: [{ number: 12 }], text: "x".repeat(5000) });

  it("hashes the file's own bytes whatever the chunks, the boundary split across them included", async () => {
    for (const size of [1, 7, 61, 4096, 100_000])
      expect(await hashFirstPart(body(file, size), BOUNDARY, 1_000_000)).toEqual({
        ok: true,
        hash: sha(file),
      });
  });

  it("says when no file was chosen, the body is too large, or it is not one part", async () => {
    expect(await hashFirstPart(body("", 13), BOUNDARY, 1_000_000)).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(await hashFirstPart(body(file, 512), BOUNDARY, 1000)).toEqual({
      ok: false,
      reason: "too_large",
    });
    expect(await hashFirstPart(body(file, 512), "another", 1_000_000)).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(await hashFirstPart(null, BOUNDARY, 1000)).toEqual({ ok: false, reason: "malformed" });
  });

  it("reads the boundary from the content type", () => {
    expect(boundaryOf(`multipart/form-data; boundary=${BOUNDARY}`)).toBe(BOUNDARY);
    expect(boundaryOf('multipart/form-data; boundary="a b"')).toBe("a b");
    expect(boundaryOf("application/json")).toBeUndefined();
  });

  it("runs only a few checks at once, and answers busy past them", async () => {
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    const running = Array.from({ length: UPLOADS_AT_ONCE }, () => oneOfFew(() => held));
    expect(await oneOfFew(async () => "ran")).toBe("busy");
    release();
    await Promise.all(running);
    expect(await oneOfFew(async () => "ran")).toBe("ran");
  });
});
