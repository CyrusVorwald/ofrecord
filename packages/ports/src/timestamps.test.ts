import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isPortError } from "./errors.ts";
import {
  fakeTimestampAuthority,
  memoryTimestamps,
  timestampsContract,
} from "./testing/timestamps.ts";
import { readTimestampResponse, timestampRequest, tokenInfo } from "./timestamps.ts";

timestampsContract("memory", () => memoryTimestamps());

describe("timestamp responses", () => {
  const digest = new Uint8Array(createHash("sha256").update("package.json").digest());

  it("reads the time and the digest a granted response states", async () => {
    const at = new Date("2026-05-03T14:05:07Z");
    const tsa = await fakeTimestampAuthority(() => at);
    const nonce = randomBytes(8);
    const read = readTimestampResponse(tsa.respond(timestampRequest(digest, nonce)), digest, nonce);
    expect(read.at).toEqual(at);
    expect(Buffer.from(tokenInfo(read.token).digest).equals(Buffer.from(digest))).toBe(true);
  });

  it("refuses an answer for another digest or another request, or a refusal", async () => {
    const tsa = await fakeTimestampAuthority();
    const nonce = randomBytes(8);
    const response = tsa.respond(timestampRequest(digest, nonce));
    const other = new Uint8Array(32);
    expect(() => readTimestampResponse(response, other, nonce)).toThrow(/another digest/);
    expect(() => readTimestampResponse(response, digest, randomBytes(8))).toThrow(
      /another request/,
    );
    const refused = Uint8Array.of(0x30, 0x05, 0x30, 0x03, 0x02, 0x01, 0x02);
    let caught: unknown;
    try {
      readTimestampResponse(refused, digest, nonce);
    } catch (error) {
      caught = error;
    }
    expect(isPortError(caught, "provider_error")).toBe(true);
  });
});
