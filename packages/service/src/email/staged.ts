import type { Ports } from "@ofrecord/ports";
import { EMAIL_UPLOAD_BYTES_MAX } from "@ofrecord/schemas/limits";
import { checkMagicLink, type ResolvedLink } from "../auth/magic-links.ts";
import {
  putCapped,
  type ReadBack,
  readStoredFile,
  reservePendingUpload,
  UNKNOWN_CONTENT_TYPE,
} from "../documents/files.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext, ServiceDeps } from "../registry/definition.ts";

/**
 * A file an emailed page posted, stored as it arrived, before the post's other fields are read
 * (quality api D-9, streamed): the page's Outcome comes after its files, so whether the file is
 * taken is known only once its bytes are in. Its `pending_uploads` row is reserved first and never
 * confirmed until the file is added, so a file not taken, or one a failure left, is deleted at once
 * or by the worker's sweep of unconfirmed uploads.
 */
export interface StagedFile {
  /** The reserved upload's id, the File id in its key. */
  id: string;
  key: string;
  /** What the bytes were as they streamed into storage, which the read back must match. */
  size: number;
  sha256: string;
  contentType: string;
  originalName: string;
}

/** A file part that passed `EMAIL_UPLOAD_BYTES_MAX`: nothing of it is kept. */
export interface TooLargeFile {
  tooLarge: true;
}

export const isStaged = (file: StagedFile | TooLargeFile): file is StagedFile =>
  !("tooLarge" in file);

const EMAIL_STAGE_OPERATION = "email-stage-file";

/**
 * Stores one posted file under a reserved upload (docs/api-surface.md, Emailed pages). The link is
 * checked and the row reserved in a transaction that commits before the first byte is stored, so a
 * process killed while bytes arrive leaves a row the sweep finds, and no connection is held while
 * they do. No type or permission is checked here: a Return is never refused for a file it does not
 * take (D-4), and the post's own operation checks both for the files it takes. The row's size is
 * the most it can hold, since the bytes have not arrived; nothing reads an emailed row's size.
 */
export async function emailStageFile(
  executor: ServiceDeps,
  link: ResolvedLink,
  input: { signedInAs?: string; accessCode?: string; contentType: string; originalName: string },
  body: ReadableStream<Uint8Array>,
): Promise<StagedFile> {
  const contentType = input.contentType.trim() || UNKNOWN_CONTENT_TYPE;
  const caller: CallerContext = { session: link.session, actor: link.actor, channel: "email" };
  const reserved = await runAs(executor, caller, EMAIL_STAGE_OPERATION, async (ctx) => {
    await checkMagicLink(ctx, link, input.signedInAs, input.accessCode);
    return reservePendingUpload(ctx, {
      documentId: null,
      projectId: link.projectId,
      contentType,
      sizeBytes: EMAIL_UPLOAD_BYTES_MAX,
    });
  });
  const stored = await putCapped(
    executor.ports,
    reserved.key,
    body,
    contentType,
    EMAIL_UPLOAD_BYTES_MAX,
  );
  return { ...reserved, ...stored, contentType, originalName: input.originalName };
}

/** Deletes staged files' bytes; a delete that fails leaves them to the sweep. */
export async function discardStaged(
  ports: Pick<Ports, "storage">,
  files: readonly (StagedFile | TooLargeFile)[],
): Promise<void> {
  await Promise.all(files.filter(isStaged).map((f) => ports.storage.delete(f.key).catch(() => {})));
}

/**
 * Reads a staged file back once, hashing it and extracting its text as every channel does
 * (`readStoredFile`). Storage must hold what streamed in: a different hash or size is a fault, not
 * the person's mistake, and the bytes are deleted.
 */
export async function readStaged(
  ports: Pick<Ports, "storage" | "documentProcessing">,
  file: StagedFile,
): Promise<ReadBack> {
  try {
    const read = await readStoredFile(ports, file.key, file.contentType);
    if (read.sha256 !== file.sha256 || read.size !== file.size)
      throw new Error(
        `Storage holds other bytes than were sent for ${file.key}: ${read.size} bytes, ${read.sha256}; sent ${file.size} bytes, ${file.sha256}.`,
      );
    return read;
  } catch (error) {
    await ports.storage.delete(file.key).catch(() => {});
    throw error;
  }
}
