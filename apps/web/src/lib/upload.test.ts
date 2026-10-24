import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeUpload, fakeUploads } from "../testing/uploads";
import { putFile } from "./upload";

const reserved = (n: number) => ({
  file_id: `0190a000-0000-7000-8000-00000000f00${n}`,
  upload: {
    url: `/storage/org/file-${n}?sig=x`,
    method: "PUT" as const,
    headers: { "Content-Type": "application/pdf" },
    expires_at: "2026-09-28T10:15:00.000Z",
  },
});
let restore: () => void;
beforeEach(() => {
  restore = fakeUploads();
});
afterEach(() => {
  restore();
});

describe("putFile", () => {
  const file = new Blob(["%PDF-1.7"], { type: "" });
  const options = { onProgress: () => {}, signal: new AbortController().signal };

  it("sends exactly the answered headers and reports the share sent", async () => {
    const shares: number[] = [];
    FakeUpload.answer = (request) => {
      request.progress(0.5);
      request.upload.onprogress?.({ lengthComputable: false });
      request.finish();
    };
    await putFile(reserved(1).upload, file, { ...options, onProgress: (s) => shares.push(s) });
    const [sent] = FakeUpload.sent;
    expect(sent).toMatchObject({ method: "PUT", url: "/storage/org/file-1?sig=x", body: file });
    expect(sent?.headers).toEqual({ "Content-Type": "application/pdf" });
    expect(shares).toEqual([0.5]);
  });

  it("says the upload stopped when storage refuses it or the connection fails", async () => {
    FakeUpload.answer = (request) => request.finish(403);
    await expect(putFile(reserved(1).upload, file, options)).rejects.toMatchObject({
      code: "network",
      message: "The upload stopped. Check your connection, then try again.",
    });
    FakeUpload.answer = (request) => request.fail();
    await expect(putFile(reserved(1).upload, file, options)).rejects.toMatchObject({
      code: "network",
    });
  });

  it("aborts when its signal does, and sends nothing when it already has", async () => {
    FakeUpload.answer = () => {};
    const controller = new AbortController();
    const sending = putFile(reserved(1).upload, file, { ...options, signal: controller.signal });
    controller.abort();
    await expect(sending).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeUpload.sent[0]?.aborted).toBe(true);

    await expect(
      putFile(reserved(1).upload, file, { ...options, signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeUpload.sent).toHaveLength(1);
  });
});
