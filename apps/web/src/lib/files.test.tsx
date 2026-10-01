import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "../testing/render-hook";
import { useDownload, versionLink } from "./files";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});

describe("a download", () => {
  it("reads a fresh link from the read it is given at each press", async () => {
    const clicked: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.href);
    });
    let n = 0;
    const read = vi.fn(async () => ({ download_url: `/storage/package.zip?sig=${++n}` }));
    const queryClient = new QueryClient();
    const { result } = renderHook(useDownload, undefined, (children) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ));
    await act(() => result.current.mutateAsync(read));
    await act(() => result.current.mutateAsync(read));
    expect(read).toHaveBeenCalledTimes(2);
    expect(clicked).toEqual([
      `${window.location.origin}/storage/package.zip?sig=1`,
      `${window.location.origin}/storage/package.zip?sig=2`,
    ]);
  });

  it("refuses a read that answers no link", async () => {
    const queryClient = new QueryClient();
    const { result } = renderHook(useDownload, undefined, (children) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ));
    await expect(
      act(() => result.current.mutateAsync(async () => ({ download_url: null }))),
    ).rejects.toThrow("The download link is not one the app can open.");
  });

  it("fails at once offline with the unreachable server's message, and never downloads later", async () => {
    onlineManager.setOnline(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const queryClient = new QueryClient();
    const { result } = renderHook(useDownload, undefined, (children) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ));
    await expect(
      act(() => result.current.mutateAsync(versionLink("0190a000-0000-7000-8000-000000000001"))),
    ).rejects.toThrow("The server could not be reached. Check your connection and try again.");
    act(() => onlineManager.setOnline(true));
    expect(result.current.isPaused).toBe(false);
    expect(click).not.toHaveBeenCalled();
  });
});
