import { isPortError } from "@ofrecord/ports";
import { pdfRendererContract, pdfTextOf, requireService } from "@ofrecord/ports/testing";
import type { Browser, LaunchOptions } from "playwright-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chromiumPdfRenderer } from "./renderer.ts";

const executablePath = requireService("CHROMIUM_PATH");
const TIMEOUT = 60_000;

const page = (body: string, title = "T") =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

describe.skipIf(!executablePath)("chromium PDF renderer", () => {
  pdfRendererContract("chromium", () =>
    chromiumPdfRenderer({ executablePath: executablePath as string }),
  );

  it(
    "answers render_failed when a render takes longer than its limit",
    async () => {
      const renderer = chromiumPdfRenderer({
        executablePath: executablePath as string,
        timeoutMs: 1,
      });
      try {
        const lines = Array.from({ length: 3000 }, (_, i) => `<p>Line ${i}</p>`).join("");
        await expect(renderer.render(page(lines), { format: "Letter" })).rejects.toSatisfy((e) =>
          isPortError(e, "render_failed"),
        );
      } finally {
        await renderer.close();
      }
    },
    TIMEOUT,
  );

  it(
    "renders concurrent calls one at a time, each with its own content",
    async () => {
      const renderer = chromiumPdfRenderer({ executablePath: executablePath as string });
      try {
        const results = await Promise.all(
          ["One", "Two", "Three", "Four"].map((word) =>
            renderer.render(page(`<p>Body ${word}</p>`), { format: "A4" }),
          ),
        );
        const texts = await Promise.all(results.map(async (b) => (await pdfTextOf(b)).join(" ")));
        expect(texts.map((t) => /Body (\w+)/.exec(t)?.[1])).toEqual([
          "One",
          "Two",
          "Three",
          "Four",
        ]);
      } finally {
        await renderer.close();
      }
    },
    TIMEOUT,
  );

  it(
    "makes each heading a bookmark, in a tagged PDF",
    async () => {
      const renderer = chromiumPdfRenderer({ executablePath: executablePath as string });
      try {
        const pdf = await renderer.render(page("<h2>2. Summary</h2><p>a</p><h2>3. Timeline</h2>"), {
          format: "Letter",
        });
        const text = Buffer.from(pdf).toString("latin1");
        expect(text).toMatch(/\/Type \/Outlines/);
        expect(text).toMatch(/\/Outlines \d+ 0 R/);
        // Tagged: the structure tree a screen reader reads the document by.
        expect(text).toMatch(/\/StructTreeRoot \d+ 0 R/);
      } finally {
        await renderer.close();
      }
    },
    TIMEOUT,
  );

  it(
    "prints only the half of the header and footer given, never Chromium's date, title, address, or page count",
    async () => {
      const renderer = chromiumPdfRenderer({ executablePath: executablePath as string });
      const title = "Quarterly Zebra Ledger";
      try {
        const firstPage = async (halves: { headerHtml?: string; footerHtml?: string }) =>
          (
            await pdfTextOf(
              await renderer.render(page("<p>Body text</p>", title), { format: "A4", ...halves }),
            )
          )[0] ?? "";
        const style = 'style="font-size:10px"';
        const footed = await firstPage({ footerHtml: `<p ${style}>Foot words</p>` });
        const headed = await firstPage({ headerHtml: `<p ${style}>Head words</p>` });
        expect(footed).toContain("Foot words");
        expect(headed).toContain("Head words");
        for (const text of [footed, headed]) {
          expect(text).toContain("Body text");
          expect(text).not.toContain(title);
          expect(text).not.toMatch(/\d{1,2}\/\d{1,2}\/\d{2,4}/);
          expect(text).not.toMatch(/about:blank|\b1\/1\b/);
        }
      } finally {
        await renderer.close();
      }
    },
    TIMEOUT,
  );
});

describe("chromium PDF renderer without a browser", () => {
  it(
    "answers unavailable when the browser cannot start, and again on the next call",
    async () => {
      const renderer = chromiumPdfRenderer({ executablePath: "/nonexistent/chrome" });
      await expect(renderer.render(page("<p>x</p>"), { format: "Letter" })).rejects.toSatisfy((e) =>
        isPortError(e, "unavailable"),
      );
      await expect(renderer.render(page("<p>x</p>"), { format: "Letter" })).rejects.toSatisfy((e) =>
        isPortError(e, "unavailable"),
      );
      await renderer.close();
    },
    TIMEOUT,
  );
});

/** A stand-in browser: `pdf` answers `answer`, and closing a context or the browser answers `closed`. */
function fakeBrowser(answer: () => Promise<Buffer>, closed: () => Promise<void>) {
  const calls = {
    pdf: [] as unknown[],
    contextOptions: [] as unknown[],
    routes: [] as ((route: { abort: (code: string) => void }) => void)[],
    contexts: 0,
    closes: 0,
  };
  const page = {
    setContent: async () => undefined,
    emulateMedia: async () => undefined,
    pdf: (options: unknown) => {
      calls.pdf.push(options);
      return answer();
    },
  };
  const context = {
    route: async (_: string, handler: (typeof calls.routes)[number]) => {
      calls.routes.push(handler);
    },
    newPage: async () => page,
    close: closed,
  };
  const browser = {
    on: () => browser,
    newContext: async (options: unknown) => {
      calls.contexts++;
      calls.contextOptions.push(options);
      return context;
    },
    close: () => {
      calls.closes++;
      return closed();
    },
  };
  return { browser: browser as unknown as Browser, calls };
}

const never = <T>() => new Promise<T>(() => undefined);

describe("chromium PDF renderer with a stand-in browser", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    return () => vi.useRealTimers();
  });

  it("launches with the hardening flags and renders offline, without scripts", async () => {
    const launched: LaunchOptions[] = [];
    const fake = fakeBrowser(
      async () => Buffer.from("%PDF-1.7"),
      async () => undefined,
    );
    const renderer = chromiumPdfRenderer({
      launch: async (options) => {
        launched.push(options);
        return fake.browser;
      },
    });
    const bytes = await renderer.render(page("<p>x</p>"), { format: "A4" });
    expect(new TextDecoder().decode(bytes)).toBe("%PDF-1.7");
    await renderer.close();
    const args = launched[0]?.args ?? [];
    expect(launched[0]?.chromiumSandbox).toBe(true);
    expect(args).toContain("--disable-dev-shm-usage");
    expect(args).toContain("--proxy-server=127.0.0.1:9");
    expect(args).toContain("--proxy-bypass-list=<-loopback>");
    expect(args).toContain("--disable-background-networking");
    expect(fake.calls.contextOptions).toEqual([{ javaScriptEnabled: false, offline: true }]);
    const route = { abort: vi.fn() };
    fake.calls.routes[0]?.(route);
    expect(route.abort).toHaveBeenCalledWith("blockedbyclient");
    expect(fake.calls.pdf).toEqual([expect.objectContaining({ displayHeaderFooter: false })]);
    expect(fake.calls.pdf[0]).not.toHaveProperty("headerTemplate");
    expect(fake.calls.pdf[0]).not.toHaveProperty("footerTemplate");
  });

  it("closes the browser once it has rendered nothing for its idle time, and starts it again for the next render", async () => {
    // Runtime audit R3-8: once started, the browser stayed up for the process's life.
    const fake = fakeBrowser(
      async () => Buffer.from("%PDF-1.7"),
      async () => undefined,
    );
    let launches = 0;
    const renderer = chromiumPdfRenderer({
      idleCloseMs: 1000,
      launch: async () => {
        launches += 1;
        return fake.browser;
      },
    });
    await renderer.render(page("<p>x</p>"), { format: "A4" });
    await vi.advanceTimersByTimeAsync(999);
    expect(fake.calls.closes).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.calls.closes).toBe(1);
    await renderer.render(page("<p>y</p>"), { format: "A4" });
    expect(launches).toBe(2);
    await renderer.close();
  });

  it("launches without the sandbox only when the deployment says it cannot have one", async () => {
    const launched: LaunchOptions[] = [];
    const fake = fakeBrowser(
      async () => Buffer.from("%PDF-1.7"),
      async () => undefined,
    );
    const renderer = chromiumPdfRenderer({
      sandbox: false,
      launch: async (options) => {
        launched.push(options);
        return fake.browser;
      },
    });
    await renderer.render(page("<p>x</p>"), { format: "A4" });
    await renderer.close();
    expect(launched[0]?.chromiumSandbox).toBe(false);
  });

  it("drops a browser that stops answering, so the next render is not held up by it", async () => {
    const timeoutMs = 150;
    let launches = 0;
    const renderer = chromiumPdfRenderer({
      timeoutMs,
      closeTimeoutMs: timeoutMs,
      // Long enough that the second render waits out the first rather than giving up.
      queueTimeoutMs: 10 * timeoutMs,
      launch: async () => {
        launches++;
        return fakeBrowser(never, never).browser;
      },
    });
    const settled: unknown[] = [];
    for (const word of ["One", "Two"])
      renderer.render(page(`<p>${word}</p>`), { format: "A4" }).catch((e) => settled.push(e));
    // Each render waits out its own time and no more; the wedged close is not waited on.
    await vi.advanceTimersByTimeAsync(timeoutMs - 1);
    expect(settled).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(timeoutMs);
    expect(settled).toHaveLength(2);
    expect(settled.every((e) => isPortError(e, "render_failed"))).toBe(true);
    expect(launches).toBe(2);
    await renderer.close();
  });

  it("closes a dropped browser once without waiting, and leaves ending the process to playwright", async () => {
    const closeTimeoutMs = 50;
    const fake = fakeBrowser(never, never);
    const renderer = chromiumPdfRenderer({
      timeoutMs: 100,
      closeTimeoutMs,
      launch: async () => fake.browser,
    });
    const refused = expect(renderer.render(page("<p>One</p>"), { format: "A4" })).rejects.toSatisfy(
      (e) => isPortError(e, "render_failed"),
    );
    await vi.advanceTimersByTimeAsync(100);
    await refused;
    // The first close never settles; well past the close limit, nothing asks it again.
    await vi.advanceTimersByTimeAsync(3 * closeTimeoutMs);
    expect(fake.calls.closes).toBe(1);
    await renderer.close();
  });

  it("answers render_failed to a render that waits too long for its turn, and never starts it", async () => {
    const held = Promise.withResolvers<Buffer>();
    const fake = fakeBrowser(
      () => held.promise,
      async () => undefined,
    );
    const renderer = chromiumPdfRenderer({
      timeoutMs: 10_000,
      queueTimeoutMs: 100,
      launch: async () => fake.browser,
    });
    const first = renderer.render(page("<p>One</p>"), { format: "A4" });
    const refused = expect(renderer.render(page("<p>Two</p>"), { format: "A4" })).rejects.toSatisfy(
      (e) => isPortError(e, "render_failed"),
    );
    await vi.advanceTimersByTimeAsync(100);
    await refused;
    held.resolve(Buffer.from("%PDF-1.7"));
    expect(new TextDecoder().decode(await first)).toBe("%PDF-1.7");
    // The abandoned render's turn passed straight on: one context, one page printed.
    expect(fake.calls.contexts).toBe(1);
    expect(fake.calls.pdf).toHaveLength(1);
    const third = await renderer.render(page("<p>Three</p>"), { format: "A4" });
    expect(new TextDecoder().decode(third)).toBe("%PDF-1.7");
    await renderer.close();
  });

  it("drops the browser when a finished render's context does not close in time", async () => {
    let launches = 0;
    const renderer = chromiumPdfRenderer({
      closeTimeoutMs: 50,
      launch: async () => {
        launches++;
        return fakeBrowser(async () => Buffer.from("%PDF-1.7"), never).browser;
      },
    });
    const rendered = Promise.all(
      ["One", "Two"].map((word) => renderer.render(page(`<p>${word}</p>`), { format: "A4" })),
    );
    await vi.advanceTimersByTimeAsync(2 * 50);
    await rendered;
    expect(launches).toBe(2);
    await renderer.close();
  });
});
