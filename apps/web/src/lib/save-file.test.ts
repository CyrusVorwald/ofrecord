import { afterEach, describe, expect, it, vi } from "vitest";
import { saveText } from "./save-file";

describe("saveText", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("saves the text under its name, and revokes the link only once the download has begun", () => {
    vi.useFakeTimers();
    const create = vi.fn(() => "blob:sentinel");
    const revoke = vi.fn();
    // jsdom has no object URLs: a URL class of the test's own, which unstubGlobals puts back.
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = create;
        static override revokeObjectURL = revoke;
      },
    );
    const clicked: { href: string; download: string; inDocument: boolean }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ href: this.href, download: this.download, inDocument: this.isConnected });
    });
    saveText("purchasing-overdue-2026-10-27.csv", "Case\r\n");
    expect(clicked).toEqual([
      { href: "blob:sentinel", download: "purchasing-overdue-2026-10-27.csv", inDocument: true },
    ]);
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith("blob:sentinel");
    expect(document.querySelector("a[download]")).toBeNull();
  });
});
