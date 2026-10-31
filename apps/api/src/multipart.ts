import { once } from "node:events";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  EMAIL_UPLOAD_LIMIT,
  EMAIL_UPLOAD_MAX_BYTES,
  EVIDENCE_PER_CASE_MAX,
} from "@ofrecord/schemas/limits";
import {
  fileTooLarge,
  isServiceError,
  type StagedFile,
  type TooLargeFile,
} from "@ofrecord/service";
import busboy from "busboy";

/**
 * An emailed page's multipart post, read as it arrives (quality api D-9, streamed): its text
 * fields kept, each file the route takes handed on to be stored as its bytes come, one at a time,
 * so the process holds a few buffers of a file, never the file. busboy parses; its backpressure
 * holds the request while a file's bytes wait on storage. A browser posts a form in the order its
 * fields stand on the page, so a page's Outcome arrives after its files, and the files must be
 * stored before the route knows whether it takes them.
 */

/** A file part as it starts to arrive. */
interface UploadPart {
  field: string;
  filename: string;
  contentType: string;
  body: ReadableStream<Uint8Array>;
}

/** Why a post was not read: too large in a way the page says at the file, or as a whole form. */
export type UploadRefusal = "file too large" | "form too large" | "malformed";

export type ReadUpload =
  | { fields: FormData; files: { field: string; file: StagedFile | TooLargeFile }[] }
  | { refused: UploadRefusal }
  /** Storing a file failed other than for its size (a link refused under the lock, a fault): every file stored deleted, the fields read. */
  | { failed: unknown; fields: FormData };

export interface UploadRoute {
  /** Whether the route reads a file field; only the first part of each such field is stored. */
  takes: (field: string) => boolean;
  /**
   * Whether a file past `EMAIL_UPLOAD_MAX_BYTES` goes on as too large, for the route to judge once
   * the rest is read (a decision, which takes it only with an Outcome that satisfies, D-4), or
   * refuses the post (a file added, which always takes it).
   */
  keepsTooLarge: boolean;
  /**
   * The most its text fields may hold together, names and values: a decision's reason with an id
   * per item it cites (`EMAIL_DECISION_LIMIT`), or a file added's one text (`EMAIL_COMMENT_LIMIT`).
   */
  textLimit: number;
  stage: (part: UploadPart) => Promise<StagedFile>;
  discard: (files: readonly (StagedFile | TooLargeFile)[]) => Promise<void>;
}

/**
 * Field and part counts past any page's: one `evidence_id` per item a decision may cite, up to the
 * most a Case holds, and room for the reason, the asks, a Check's reasons, and the file rows.
 */
const MOST_FIELDS = EVIDENCE_PER_CASE_MAX + 200;
const MOST_FILES = 20;

/** The whole body past `EMAIL_UPLOAD_LIMIT`: the post is answered at once, nothing more read. */
class BodyTooLarge extends Error {}

/**
 * Reads the post. Every file it stored is deleted before it answers anything but the fields and
 * files, so a caller owns only what it is given. A limit on one file or on the text fields reads
 * the rest of the body unstored before answering, so the browser, still sending, gets the page and
 * not a broken connection; the whole body past its limit is answered at once. A failure to store a
 * file other than its size is answered once the body is read, with the fields, for the route to
 * answer as its own refusal.
 */
export async function readUpload(
  headers: { contentType: string },
  body: ReadableStream<Uint8Array> | null,
  route: UploadRoute,
): Promise<ReadUpload> {
  if (!body) return { refused: "malformed" };
  let parser: busboy.Busboy;
  try {
    parser = busboy({
      headers: { "content-type": headers.contentType },
      // A browser sends a file's name as UTF-8, kept whole, as the platform's own parser reads it.
      defParamCharset: "utf8",
      preservePath: true,
      limits: {
        // One byte past the most a file may be, so a file at the limit is not cut and stored as whole.
        fileSize: EMAIL_UPLOAD_MAX_BYTES + 1,
        fieldSize: route.textLimit,
        fields: MOST_FIELDS,
        files: MOST_FILES,
        parts: MOST_FIELDS + MOST_FILES,
      },
    });
  } catch {
    // No boundary, or not multipart.
    return { refused: "malformed" };
  }
  const fields = new FormData();
  const files: { field: string; file: StagedFile | TooLargeFile }[] = [];
  const seen = new Set<string>();
  let fieldBytes = 0;
  let refused: UploadRefusal | undefined;
  let failure: unknown;
  let staging: Promise<void> = Promise.resolve();
  const refuse = (why: UploadRefusal) => {
    refused ??= why;
  };
  parser.on("field", (name, value, info) => {
    fieldBytes += Buffer.byteLength(name) + Buffer.byteLength(value);
    if (info.valueTruncated || fieldBytes > route.textLimit) refuse("form too large");
    else if (!refused) fields.append(name, value);
  });
  for (const limit of ["fieldsLimit", "filesLimit", "partsLimit"] as const)
    parser.on(limit, () => refuse("form too large"));
  parser.on("file", (field, file, info) => {
    // A body that ends or fails inside a part errors the part too; the pipeline's own rejection
    // answers it, so a part without a listener cannot throw past the request (a skipped one above
    // all, which nothing else reads).
    file.on("error", () => {});
    if (refused || failure || !route.takes(field) || seen.has(field) || !info.filename) {
      file.resume();
      return;
    }
    seen.add(field);
    const part = { field, filename: info.filename, contentType: info.mimeType, body: webOf(file) };
    // One file at a time: the parser waits on this part's bytes until storage has taken them.
    staging = staging.then(async () => {
      const done = await stageOne(route, part, file);
      if (done.kept) files.push({ field, file: done.kept });
      if (done.refused) refuse(done.refused);
      if ("failure" in done) failure ??= done.failure;
    });
  });
  try {
    // The pipeline rejects with the first error of any stream in it, and each keeps a listener
    // after it settles, so a late error from one (busboy's on a cut body) is answered, not thrown.
    const chain = [Readable.fromWeb(body as never), counted(), parser] as const;
    for (const stream of chain) stream.on("error", () => {});
    await pipeline(...chain);
  } catch (error) {
    refuse(error instanceof BodyTooLarge ? "file too large" : "malformed");
  }
  await staging;
  if (refused || failure) {
    await route.discard(files.map((f) => f.file));
    if (refused) return { refused };
    return { failed: failure, fields };
  }
  return { fields, files };
}

/** What became of one file part: kept, refused for its size, or failed some other way. */
type StagedPart = {
  kept?: StagedFile | TooLargeFile;
  refused?: UploadRefusal;
  failure?: unknown;
};

/**
 * Stores one file part. Whatever happens, the part is read to its end, so the parser goes on; an
 * empty file is no file chosen, as a page's empty field is.
 */
async function stageOne(route: UploadRoute, part: UploadPart, file: Readable): Promise<StagedPart> {
  try {
    const stored = await route.stage(part);
    if (stored.size > 0) return { kept: stored };
    await route.discard([stored]);
    return {};
  } catch (error) {
    if (!(isServiceError(error) && error.details.too_large)) return { failure: error };
    return route.keepsTooLarge ? { kept: { tooLarge: true } } : { refused: "file too large" };
  } finally {
    // A part storage never began to read is let go too, so its bytes are read unkept.
    await part.body.cancel().catch(() => {});
    await drained(file);
  }
}

/** Counts the body as it is read and stops it past `EMAIL_UPLOAD_LIMIT`. */
function counted() {
  let size = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.byteLength;
      done(size > EMAIL_UPLOAD_LIMIT ? new BodyTooLarge() : null, chunk);
    },
  });
}

/**
 * A file part as a web stream that storage pulls at its own pace. Cancelled (storage refused it),
 * the part is still read to its end, unkept, so the parser goes on to the next; cut at the limit,
 * it errors as too large, so nothing is stored as whole.
 */
function webOf(file: Readable & { truncated?: boolean }): ReadableStream<Uint8Array> {
  let open = true;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        file.on("data", (chunk: Buffer) => {
          if (!open) return;
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          if ((controller.desiredSize ?? 1) <= 0) file.pause();
        });
        file.once("end", () => {
          if (!open) return;
          open = false;
          if (file.truncated) controller.error(fileTooLarge(EMAIL_UPLOAD_MAX_BYTES));
          else controller.close();
        });
        file.once("error", (error) => {
          if (!open) return;
          open = false;
          controller.error(error);
        });
      },
      pull() {
        file.resume();
      },
      cancel() {
        open = false;
        file.resume();
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: 64 * 1024 }),
  );
}

/** Waits until the parser has read a file part to its end, reading what is left unkept. */
async function drained(file: Readable) {
  if (file.readableEnded || file.destroyed) return;
  file.resume();
  await Promise.race([once(file, "end"), once(file, "close")]).catch(() => {});
}
