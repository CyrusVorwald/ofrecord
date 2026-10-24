import { spyOn } from "storybook/test";

/**
 * The browser's XMLHttpRequest for an upload, which records what is sent and is answered as each
 * test decides: `finish` with a status, `fail` as a dropped connection, `progress` for a share of
 * the bytes, or nothing at all, to hang until aborted.
 */
export class FakeUpload {
  static sent: FakeUpload[] = [];
  static answer: (request: FakeUpload) => void = () => {};
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: unknown;
  status = 0;
  aborted = false;
  upload: { onprogress: ((event: Partial<ProgressEvent>) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: unknown) {
    this.body = body;
    FakeUpload.sent.push(this);
    FakeUpload.answer(this);
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  finish(status = 204) {
    this.status = status;
    this.onload?.();
  }
  fail() {
    this.onerror?.();
  }
  progress(share: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded: share * 100, total: 100 });
  }
}

/**
 * Puts `FakeUpload` in place of XMLHttpRequest, answering with `answer`; returns the undo, which
 * Storybook does itself before the next story.
 */
export function fakeUploads(answer: (request: FakeUpload) => void = (r) => r.finish()) {
  FakeUpload.sent = [];
  FakeUpload.answer = answer;
  const spy = spyOn(window, "XMLHttpRequest").mockImplementation(
    () => new FakeUpload() as unknown as XMLHttpRequest,
  );
  return () => spy.mockRestore();
}

/** A small PDF named `name`, as a story drops or chooses one. */
export const pdf = (name: string) => new File(["%PDF-1.7"], name, { type: "application/pdf" });

/** Files dragged over `target` and dropped there, as a person's drag from the desktop does. */
export function dropFiles(target: Element, files: File[]) {
  const data = new DataTransfer();
  for (const f of files) data.items.add(f);
  target.dispatchEvent(
    new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: data }),
  );
  target.dispatchEvent(
    new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }),
  );
}
