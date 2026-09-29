import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import {
  cleanText,
  type DocumentProcessingPort,
  EXTRACTED_TEXT_MAX_CHARS,
  type ExtractedText,
  isTextType,
  mediaType,
} from "@ofrecord/ports";
import type { PdfTextAnswer, PdfTextJob } from "./pdf-text.worker.ts";

/**
 * Text extraction on this machine (docs/documents.md, Processing). Text formats are decoded as
 * UTF-8 while they stream, replacing what is not valid. A PDF is read in a worker thread with its
 * own heap limit and a timer that ends it, so a hostile file costs at most that thread: a parse
 * error, a timeout, running out of memory, or the thread exiting all answer unsupported. Anything
 * else is unsupported. At most `maxConcurrentPdfs` PDFs are read and parsed at once per instance, so
 * many extracting together cannot take more memory than those files and threads; the rest wait
 * unread.
 */
export interface LocalDocumentProcessingOptions {
  /** A larger PDF answers unsupported without being parsed. Default 64 MiB. */
  maxPdfBytes?: number;
  /** How long one PDF may take. Default 30 seconds. */
  timeoutMs?: number;
  /** A PDF with more pages answers unsupported. Default 2000. */
  maxPages?: number;
  /** The worker thread's heap. Default 512 MB. */
  maxHeapMb?: number;
  /** How many PDFs are parsed at once; later ones wait their turn. Default 2. */
  maxConcurrentPdfs?: number;
}

const UNSUPPORTED = { unsupported: true } as const;
const workerUrl = new URL("./pdf-text.worker.ts", import.meta.url);
const packageDir = fileURLToPath(new URL("./", import.meta.resolve("pdfjs-dist/package.json")));

export function localDocumentProcessing(
  options: LocalDocumentProcessingOptions = {},
): DocumentProcessingPort {
  const maxPdfBytes = options.maxPdfBytes ?? 64 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxPages = options.maxPages ?? 2000;
  const maxHeapMb = options.maxHeapMb ?? 512;
  const turn = semaphore(Math.max(1, options.maxConcurrentPdfs ?? 2));
  return {
    async extractText({ body, contentType }): Promise<ExtractedText> {
      if (isTextType(contentType)) return { text: await decodeText(body) };
      if (mediaType(contentType) !== "application/pdf") {
        await body.cancel().catch(() => {});
        return UNSUPPORTED;
      }
      // Read in its turn, so the files waiting hold no memory.
      const answer = await turn(async () => {
        const data = await collectAtMost(body, maxPdfBytes);
        return data
          ? parsePdf(
              { data, maxPages, maxChars: EXTRACTED_TEXT_MAX_CHARS, packageDir },
              { timeoutMs, maxHeapMb },
            )
          : UNSUPPORTED;
      });
      return "text" in answer ? { text: cleanText(answer.text) } : UNSUPPORTED;
    },
  };
}

/** Runs at most `limit` tasks at once, in the order they asked. */
function semaphore(limit: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await task();
    } finally {
      // The turn passes straight to the next in line, so `running` stays counted for it.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

/** UTF-8 text as it streams, stopping once the limit is reached. */
async function decodeText(body: ReadableStream<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const reader = body.getReader();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true }).replaceAll("\u0000", "");
      if (text.length > EXTRACTED_TEXT_MAX_CHARS) {
        await reader.cancel().catch(() => {});
        return cleanText(text);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return cleanText(text + decoder.decode());
}

/** The whole body, or null once it passes `max` bytes. */
async function collectAtMost(
  body: ReadableStream<Uint8Array>,
  max: number,
): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const isAnswer = (message: unknown): message is PdfTextAnswer =>
  typeof message === "object" &&
  message !== null &&
  ((message as { text?: unknown }).text !== undefined || "unsupported" in message);

/**
 * One PDF in its own thread; every way the thread can fail answers unsupported. The answer comes
 * once the thread has ended, so a thread counts against the limit until its memory is gone.
 */
function parsePdf(
  job: PdfTextJob,
  limits: { timeoutMs: number; maxHeapMb: number },
): Promise<PdfTextAnswer> {
  return new Promise((resolve) => {
    let settled = false;
    const worker = new Worker(workerUrl, {
      workerData: job,
      transferList: [job.data.buffer as ArrayBuffer],
      resourceLimits: {
        maxOldGenerationSizeMb: limits.maxHeapMb,
        maxYoungGenerationSizeMb: Math.min(64, limits.maxHeapMb),
        stackSizeMb: 4,
      },
      stdout: true,
      stderr: true,
    });
    const finish = (answer: PdfTextAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const done = () => resolve(answer);
      worker.terminate().then(done, done);
    };
    const timer = setTimeout(() => finish(UNSUPPORTED), limits.timeoutMs);
    worker.stdout.resume();
    worker.stderr.resume();
    // Node's watch mode posts messages of its own from every thread, so only an answer settles it.
    worker.on("message", (message: unknown) => {
      if (isAnswer(message)) finish(message);
    });
    worker.once("error", () => finish(UNSUPPORTED));
    worker.once("exit", () => finish(UNSUPPORTED));
  });
}
