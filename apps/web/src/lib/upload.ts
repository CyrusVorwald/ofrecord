import { useEffect, useRef, useState } from "react";
import { ApiError, apiFetch, type Output } from "./api";
import { useCommand } from "./command";
import { uuidv7 } from "./ids";
import { isSignedOut, setSessionEnded } from "./session";

// Adding a file to a requirement (docs/client-architecture.md, Adding a file): the upload is
// reserved, the bytes go to its signed link, and `add-evidence` names the upload; the server
// checks the file, processes it, and adds it, so the client judges nothing about it.

type Upload = Output<"create-upload">["upload"];

const stopped = () =>
  new ApiError(0, {
    error: {
      code: "network",
      message: "The upload stopped. Check your connection, then try again.",
      request_id: null,
    },
  });

const cancelled = () => new DOMException("The upload was cancelled.", "AbortError");

/**
 * Sends a file to its signed link with exactly the headers the reservation answered, reporting
 * the share sent. `fetch` cannot report an upload's progress; XMLHttpRequest can. Aborting the
 * signal, before or during, rejects with an `AbortError`.
 */
export function putFile(
  upload: Upload,
  file: Blob,
  { onProgress, signal }: { onProgress: (share: number) => void; signal: AbortSignal },
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(cancelled());
    const request = new XMLHttpRequest();
    request.open(upload.method, upload.url);
    for (const [name, value] of Object.entries(upload.headers)) {
      request.setRequestHeader(name, value);
    }
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    request.onload = () => (request.status < 300 ? resolve() : reject(stopped()));
    request.onerror = () => reject(stopped());
    request.onabort = () => reject(cancelled());
    signal.addEventListener("abort", () => request.abort(), { once: true });
    request.send(file);
  });
}

/**
 * The add-file flow for one requirement. An upload is reserved and sent afresh for each file, and
 * after one that stopped, so a half-used link is never sent to again; once uploaded, the file is
 * kept until it is added or the server no longer has it, so a refusal lets the reader choose
 * another type and send the same upload. Cancel, or leaving, stops it at any moment before the
 * command is sent; once sent, the command keeps its key across a network failure.
 */
export function useAddFile({
  projectId,
  caseId,
  requirementId,
}: {
  projectId: string;
  caseId: string;
  requirementId: string;
}) {
  const command = useCommand("add-evidence", { projectId, caseId });
  const [uploaded, setUploaded] = useState<{ file: File; fileId: string } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [failure, setFailure] = useState<{ file: File; error: unknown } | null>(null);
  const cancel = useRef<AbortController | null>(null);
  useEffect(() => () => cancel.current?.abort(), []);

  const upload = async (file: File, signal: AbortSignal): Promise<string | null> => {
    setFailure(null);
    setProgress(0);
    try {
      const reserved = await apiFetch(
        "create-upload",
        { project_id: projectId, content_type: file.type, size_bytes: file.size },
        { idempotencyKey: uuidv7(), signal },
      );
      await putFile(reserved.upload, file, { onProgress: setProgress, signal });
      setUploaded({ file, fileId: reserved.file_id });
      return reserved.file_id;
    } catch (error) {
      if (isSignedOut(error)) setSessionEnded(true);
      if (!signal.aborted) setFailure({ file, error });
      return null;
    } finally {
      setProgress(null);
    }
  };

  const gone =
    command.error instanceof ApiError && command.error.refusal?.code === "upload-missing";

  return {
    /** Uploads the file unless it already is, then adds it; resolves to the answer, or null. */
    add: async (file: File, type: string, name: string) => {
      const controller = new AbortController();
      cancel.current = controller;
      const kept = uploaded?.file === file && !gone ? uploaded.fileId : null;
      const fileId = kept ?? (await upload(file, controller.signal));
      if (!fileId || controller.signal.aborted) return null;
      cancel.current = null;
      const result = await command.send({
        kind: "document",
        requirement_id: requirementId,
        file_id: fileId,
        document_type_slug: type,
        original_name: file.name,
        ...(name.trim() ? { name } : {}),
      });
      if (result) setUploaded(null);
      return result;
    },
    cancel: () => cancel.current?.abort(),
    /** The share of the bytes sent while an upload runs, the only time it can be cancelled. */
    progress,
    /** Why the last upload stopped, and of which file; a cancelled one is no failure. */
    failure,
    commandError: command.error,
    adding: command.isPending,
  };
}
