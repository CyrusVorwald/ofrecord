import { toast } from "@ofrecord/ui/components/toast";
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "./copy-link";

/** The titles the toasts said. */
const said = (added: { mock: { calls: unknown[][] } }) =>
  added.mock.calls.map(([options]) => (options as { title?: string }).title);

/** The clipboard `write` and `writeText` given, in place of the browser's. */
const clipboard = (methods: Partial<Clipboard>) =>
  Object.defineProperty(navigator, "clipboard", { value: methods, configurable: true });

/** A `ClipboardItem` that holds what it was given, as the browser's does. */
class HeldItem {
  readonly items: Record<string, Promise<Blob>>;
  constructor(items: Record<string, Promise<Blob>>) {
    this.items = items;
  }
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("copying text", () => {
  it("copies and says so; a refused clipboard says the link could not be copied", async () => {
    const added = vi.spyOn(toast, "add");
    const writeText = vi.fn(() => Promise.resolve());
    clipboard({ writeText });
    await expect(copyText("https://example.test/a", "Copied the link.")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://example.test/a");
    clipboard({ writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) });
    await expect(copyText("https://example.test/b", "Copied the link.")).resolves.toBe(false);
    expect(said(added)).toEqual(["Copied the link.", "The link could not be copied."]);
  });

  it("writes a promised link within the call, as Safari asks inside the press (quality web-9b, 3)", async () => {
    const added = vi.spyOn(toast, "add");
    vi.stubGlobal("ClipboardItem", HeldItem);
    const written: string[] = [];
    const write = vi.fn(async ([item]: HeldItem[]) => {
      const blob = await item?.items["text/plain"];
      if (blob) written.push(await blob.text());
    });
    const writeText = vi.fn(() => Promise.resolve());
    clipboard({ write, writeText } as unknown as Partial<Clipboard>);
    let give: (text: string) => void = () => {};
    const done = copyText(
      new Promise<string>((resolve) => {
        give = resolve;
      }),
      "Copied the link.",
    );
    expect(write).toHaveBeenCalledTimes(1);
    give("https://example.test/kept");
    await expect(done).resolves.toBe(true);
    expect(written).toEqual(["https://example.test/kept"]);
    expect(writeText).not.toHaveBeenCalled();
    expect(said(added)).toEqual(["Copied the link."]);

    // A promise that rejects is the caller's failure, said by the caller, not the clipboard's.
    const kept = new Error("Sentinel the run could not be kept.");
    await expect(copyText(Promise.reject(kept), "Copied the link.")).rejects.toBe(kept);
    expect(said(added)).toEqual(["Copied the link."]);
  });
});
