import { ApiError, type Output } from "./api";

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
