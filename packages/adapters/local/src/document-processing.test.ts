import { documentProcessingContract, minimalPdf, streamOf } from "@ofrecord/ports/testing";
import { describe, expect, it, vi } from "vitest";
import { localDocumentProcessing } from "./document-processing.ts";

/** Every PDF thread this file starts, counted while it is alive. */
const threads = vi.hoisted(() => ({ alive: 0, peak: 0, started: 0, ended: 0, watchMode: false }));
vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:worker_threads")>();
  class CountedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      threads.started++;
      threads.alive++;
      threads.peak = Math.max(threads.peak, threads.alive);
      // Under `node --watch`, every thread posts the modules it loads to its parent first.
      if (threads.watchMode) {
        setImmediate(() => this.emit("message", { "watch:import": ["node:worker_threads"] }));
      }
      this.once("exit", () => {
        threads.alive--;
        threads.ended++;
      });
    }
  }
  return { ...actual, Worker: CountedWorker };
});

/*
 * Every PDF is read in a fresh thread that compiles pdf.js (about 2 MB of JavaScript) before it
 * parses: the isolation the adapter exists for. That takes about a tenth of a second on a quiet
 * machine, but CI runs every package's tests at once on a shared runner, where one PDF has taken
 * over four seconds. The tests below read at most three PDFs one after another, so each gets 30
 * seconds rather than vitest's five. The canvas warning pdf.js prints on import is not a slower
 * path: the canvas is only for rendering, which text extraction never does.
 */
vi.setConfig({ testTimeout: 30_000 });

documentProcessingContract("local", async () => localDocumentProcessing());

const pdf = (pages: string[][]) => ({
  body: streamOf(minimalPdf(pages), 4096),
  contentType: "application/pdf",
});

describe("local document processing", () => {
  it("reads a PDF's text under node --watch, whose threads post messages of their own", async () => {
    threads.watchMode = true;
    try {
      const answer = await localDocumentProcessing().extractText(pdf([["Under watch"]]));
      expect(answer).toEqual({ text: "Under watch" });
    } finally {
      threads.watchMode = false;
    }
  });

  it("answers unsupported when a PDF takes longer than its time", async () => {
    const processing = localDocumentProcessing({ timeoutMs: 1 });
    expect(await processing.extractText(pdf([["Slow"]]))).toEqual({ unsupported: true });
  });

  it("answers unsupported for a PDF over the byte limit and reads one at the limit", async () => {
    const bytes = minimalPdf([["Exact"]]);
    const read = (maxPdfBytes: number) =>
      localDocumentProcessing({ maxPdfBytes }).extractText({
        body: streamOf(bytes, 4096),
        contentType: "application/pdf",
      });
    expect(await read(bytes.byteLength)).toEqual({ text: "Exact" });
    expect(await read(bytes.byteLength - 1)).toEqual({ unsupported: true });
  });

  it("answers unsupported for a PDF over the page limit and reads one at the limit", async () => {
    const processing = localDocumentProcessing({ maxPages: 2 });
    expect(await processing.extractText(pdf([["One"], ["Two"], ["Three"]]))).toEqual({
      unsupported: true,
    });
    expect(await processing.extractText(pdf([["One"], ["Two"]]))).toEqual({
      text: "One\n\nTwo",
    });
  });

  it("answers unsupported for bytes that are not a PDF at all", async () => {
    const processing = localDocumentProcessing();
    expect(
      await processing.extractText({
        body: streamOf(new TextEncoder().encode("hello")),
        contentType: "application/pdf",
      }),
    ).toEqual({ unsupported: true });
  });

  it("parses at most two PDFs at once and answers every one", async () => {
    const processing = localDocumentProcessing();
    threads.peak = 0;
    const before = threads.started;
    const answers = await Promise.all(
      Array.from({ length: 3 }, (_, i) => processing.extractText(pdf([[`Page ${i}`]]))),
    );
    expect(answers).toEqual(Array.from({ length: 3 }, (_, i) => ({ text: `Page ${i}` })));
    expect(threads.started - before).toBe(3);
    expect(threads.peak).toBeLessThanOrEqual(2);
    expect(threads.peak).toBeGreaterThan(0);
  });

  it("reads a waiting PDF only in its turn, so at most two are held at once", async () => {
    const processing = localDocumentProcessing();
    let read = 0;
    let peak = 0;
    const before = threads.ended;
    const counted = (i: number) => {
      const source = streamOf(minimalPdf([[`Held ${i}`]]), 4096).getReader();
      let started = false;
      const body = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            if (!started) {
              started = true;
              read++;
              peak = Math.max(peak, read - (threads.ended - before));
            }
            const { done, value } = await source.read();
            if (done) controller.close();
            else controller.enqueue(value);
          },
        },
        { highWaterMark: 0 },
      );
      return { body, contentType: "application/pdf" };
    };
    const answers = await Promise.all(
      Array.from({ length: 3 }, (_, i) => processing.extractText(counted(i))),
    );
    expect(answers).toEqual(Array.from({ length: 3 }, (_, i) => ({ text: `Held ${i}` })));
    expect(peak).toBe(2);
  });

  it("takes the limit as an option, and a body that fails gives its turn back", async () => {
    const processing = localDocumentProcessing({ maxConcurrentPdfs: 1 });
    threads.peak = 0;
    await Promise.all([1, 2].map((i) => processing.extractText(pdf([[`One ${i}`]]))));
    expect(threads.peak).toBe(1);
    const failing = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("gone");
      },
    });
    await expect(
      processing.extractText({ body: failing, contentType: "application/pdf" }),
    ).rejects.toThrow("gone");
    expect(await processing.extractText(pdf([["After"]]))).toEqual({ text: "After" });
  });
});
