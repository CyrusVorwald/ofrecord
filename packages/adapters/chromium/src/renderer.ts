import {
  isPortError,
  type PdfRendererPort,
  type PdfRenderOptions,
  PortError,
} from "@ofrecord/ports";
import { type Browser, type BrowserContext, chromium, type LaunchOptions } from "playwright-core";

/**
 * The PDF renderer on Chromium's headless shell through playwright-core (ADR 0007 reason 2; ADR 0004
 * places rendering in the worker). The browser starts on the first render and stays up; renders run
 * one at a time, each in a fresh context with JavaScript off, offline, and every request aborted, so
 * the page shows only what its own HTML holds. A browser that cannot start answers `unavailable`;
 * a page that cannot be rendered in time answers `render_failed`. The time counts from before the
 * context opens, and a render that runs out of it, or a context that does not close in time, drops
 * the browser, closing it without waiting, so a wedged browser never holds up the renders queued
 * behind it; the next render starts a new one. A render also waits at most `queueTimeoutMs` for its
 * turn and then answers `render_failed` without starting, so one call ends within that wait, the
 * launch, the render, and the close however many are queued: the worker's lease on an Audit
 * package job is sized from that sum (service, audit-package/job.ts).
 */
export interface ChromiumPdfRendererOptions {
  /** The Chromium or headless shell binary; playwright-core's own download when absent. */
  executablePath?: string;
  /** How long one render may take. Default one minute. */
  timeoutMs?: number;
  /** How long starting the browser may take. Default thirty seconds. */
  launchTimeoutMs?: number;
  /** How long closing a render's context may take before the browser is dropped. Default five seconds. */
  closeTimeoutMs?: number;
  /** How long a render may wait for the renders before it. Default `timeoutMs`. */
  queueTimeoutMs?: number;
  /**
   * Chromium's own OS sandbox, on unless set false. A host that cannot give it one (a container
   * with no user namespaces and no seccomp profile that allows them) turns it off, and its
   * deployment says so: the page holds text people wrote, and the sandbox is the layer that keeps a
   * renderer bug from running with the worker's privileges.
   */
  sandbox?: boolean;
  /** Starts the browser; playwright-core's `chromium.launch` unless a test gives its own. */
  launch?: (options: LaunchOptions) => Promise<Browser>;
  /**
   * How long the browser stays up with no render before it is closed. Default five minutes: an
   * idle browser holds about 145 MB in four processes, though a package may come once a day
   * (runtime audit R3-8); the next render starts it again, which a job's lease allows for.
   */
  idleCloseMs?: number;
}

/**
 * Flags that narrow what the browser does beyond rendering: no first-run work, extensions,
 * background traffic, or component updates, and every request sent to a closed local port, so a
 * request the route handler somehow missed still reaches nothing.
 */
const HARDENING_ARGS = [
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-component-extensions-with-background-pages",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-default-apps",
  "--disable-sync",
  "--disable-domain-reliability",
  "--disable-client-side-phishing-detection",
  "--metrics-recording-only",
  "--mute-audio",
  // Shared memory in a temporary file, not /dev/shm, which a container holds to 64 MB by default,
  // so a long Audit package does not crash the renderer.
  "--disable-dev-shm-usage",
  "--proxy-server=127.0.0.1:9",
  "--proxy-bypass-list=<-loopback>",
] as const;

/** Page margins in CSS units; the header and footer print inside the top and bottom ones. */
const PAGE_MARGINS = { top: "22mm", bottom: "20mm", left: "16mm", right: "16mm" } as const;

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_LAUNCH_TIMEOUT_MS = 30_000;
const DEFAULT_CLOSE_TIMEOUT_MS = 5_000;
const DEFAULT_IDLE_CLOSE_MS = 5 * 60_000;

/** Settles with `work`, or with `undefined` once `ms` pass; answers whether `work` won. */
async function within(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** An empty template, so Chromium prints no default date and title when only one of the two is given. */
const EMPTY_TEMPLATE = "<span></span>";

export function chromiumPdfRenderer(options: ChromiumPdfRendererOptions = {}): PdfRendererPort {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const closeTimeoutMs = options.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS;
  const queueTimeoutMs = options.queueTimeoutMs ?? timeoutMs;
  const idleCloseMs = options.idleCloseMs ?? DEFAULT_IDLE_CLOSE_MS;
  const start = options.launch ?? ((o: LaunchOptions) => chromium.launch(o));
  let browser: Promise<Browser> | null = null;
  // Renders and closes take turns, so one browser serves one page at a time. A turn that fails
  // still passes the turn on.
  let queue: Promise<unknown> = Promise.resolve();

  const serialized = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };

  /**
   * As `serialized`, but the caller gives up after `waitMs` in the queue: it is answered at once,
   * and its turn, when it comes, passes straight on. A turn that has started runs to its end.
   */
  const serializedWithin = <T>(work: () => Promise<T>, waitMs: number): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      let state: "waiting" | "started" | "abandoned" = "waiting";
      const timer = setTimeout(() => {
        if (state !== "waiting") return;
        state = "abandoned";
        reject(new PortError("render_failed", "The PDF renderer was busy for too long."));
      }, waitMs);
      serialized(async () => {
        if (state === "abandoned") return undefined;
        state = "started";
        clearTimeout(timer);
        return work();
      }).then((value) => resolve(value as T), reject);
    });

  const launch = (): Promise<Browser> => {
    if (!browser) {
      const starting = start({
        headless: true,
        ...(options.executablePath ? { executablePath: options.executablePath } : {}),
        args: [...HARDENING_ARGS],
        // playwright-core turns the sandbox off unless asked (`--no-sandbox`).
        chromiumSandbox: options.sandbox ?? true,
        timeout: options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS,
        handleSIGINT: false,
        handleSIGTERM: false,
        handleSIGHUP: false,
      })
        .then((b) => {
          // A browser that dies is started again by the next render.
          b.on("disconnected", () => {
            if (browser === starting) browser = null;
          });
          return b;
        })
        .catch((cause: unknown) => {
          if (browser === starting) browser = null;
          throw new PortError("unavailable", "The PDF renderer could not start.", { cause });
        });
      browser = starting;
    }
    return browser;
  };

  /**
   * Forgets a browser that stopped answering and closes it without waiting on it. Nothing more is
   * needed to end the process: playwright-core 1.63 races the graceful close against its own
   * thirty-second limit and kills the process group when it runs out, and a second `close()`
   * would add nothing, since the server starts closing a browser once.
   */
  const drop = (starting: Promise<Browser>, b: Browser) => {
    if (browser === starting) browser = null;
    b.close().catch(() => undefined);
  };

  const renderOnce = async (html: string, render: PdfRenderOptions): Promise<Uint8Array> => {
    const starting = launch();
    const b = await starting;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new PortError("render_failed", "The PDF took too long to render.")),
        timeoutMs,
      );
    });
    let context: BrowserContext | undefined;
    const work = (async () => {
      context = await b.newContext({ javaScriptEnabled: false, offline: true });
      await context.route("**/*", (route) => route.abort("blockedbyclient"));
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: "load", timeout: timeoutMs });
      await page.emulateMedia({ media: "print" });
      const header = render.headerHtml;
      const footer = render.footerHtml;
      const decorated = header !== undefined || footer !== undefined;
      return page.pdf({
        format: render.format,
        printBackground: true,
        displayHeaderFooter: decorated,
        ...(decorated
          ? { headerTemplate: header ?? EMPTY_TEMPLATE, footerTemplate: footer ?? EMPTY_TEMPLATE }
          : {}),
        margin: PAGE_MARGINS,
        tagged: true,
        // Headings become bookmarks, so a long package is navigable (PDF/UA; docs/audit-package.md).
        outline: true,
      });
    })();
    // A lost race still settles; nothing is left waiting on it.
    work.catch(() => undefined);
    let timedOut = false;
    try {
      return await Promise.race([work, timeout]);
    } catch (cause) {
      if (isPortError(cause)) {
        timedOut = true;
        throw cause;
      }
      throw new PortError("render_failed", "The PDF could not be rendered.", { cause });
    } finally {
      clearTimeout(timer);
      const opened = context as BrowserContext | undefined;
      // A render that ran out of time leaves a browser that may not answer; it is not asked again.
      if (timedOut || !opened) drop(starting, b);
      else if (
        !(await within(
          opened.close().catch(() => undefined),
          closeTimeoutMs,
        ))
      ) {
        drop(starting, b);
      }
    }
  };

  /** Closes the browser in its turn, so a close never races a render. */
  const closeBrowser = () =>
    serialized(async () => {
      const open = browser;
      browser = null;
      if (!open) return;
      const b = await open.catch(() => null);
      if (b)
        await within(
          b.close().catch(() => undefined),
          closeTimeoutMs,
        );
    });

  // Each render asked for counts; the idle close runs only if none was asked for since it was set.
  let asked = 0;
  let idle: NodeJS.Timeout | undefined;
  const closeWhenIdle = () => {
    clearTimeout(idle);
    const seen = asked;
    idle = setTimeout(() => {
      if (asked === seen) void closeBrowser();
    }, idleCloseMs).unref();
  };

  return {
    render: (html, render) => {
      asked += 1;
      clearTimeout(idle);
      return serializedWithin(() => renderOnce(html, render), queueTimeoutMs).finally(
        closeWhenIdle,
      );
    },
    close: () => {
      clearTimeout(idle);
      return closeBrowser();
    },
  };
}
