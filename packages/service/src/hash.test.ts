import { describe, expect, it } from "vitest";
import { hashingStream, sha256Hex } from "./hash.ts";

describe("sha256Hex", () => {
  it("hashes bytes and the UTF-8 of a string the same way", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex(new TextEncoder().encode("café"))).toBe(sha256Hex("café"));
  });
});

describe("hashingStream", () => {
  it("hashes the whole stream, read once, whatever its reader left", async () => {
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const text of ["ab", "cd", "ef"]) controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      },
    });
    const read = hashingStream(source);
    const reader = read.stream.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("ab");
    await reader.cancel();
    expect(await read.rest()).toEqual({ sha256: sha256Hex("abcdef"), size: 6 });
  });

  it("cancels its source, so a reader that gives up leaves nothing open", async () => {
    const cancelled: unknown[] = [];
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("ab"));
      },
      cancel(reason) {
        cancelled.push(reason);
      },
    });
    await hashingStream(source).cancel("extraction failed");
    expect(cancelled).toEqual(["extraction failed"]);
  });
});
