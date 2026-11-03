import type { EvidenceItem } from "@ofrecord/schemas";
import { MAX_PDF_READ_BYTES } from "@ofrecord/schemas/limits";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import { setSingleKeys } from "@/lib/actions";
import type { Openable } from "@/lib/files";
import { keys } from "@/lib/keys";
import { failure, json } from "@/testing/fixtures";
import {
  caseQueries,
  documentVersion,
  evidence,
  mockApi,
  never,
  quotePdf,
  settled,
  storyCase,
  textRendition,
  watchEngines,
  wide,
} from "@/testing/stories";
import { CommandPalette } from "../shell/command-palette";
import { DocumentViewer, OPEN_DEADLINE_MS } from "./document-viewer";

const pdf = evidence(1, {
  document_name: "Laptop quote",
  file_text: "Sentinel PDF, 45 KB.",
  size_bytes: 45_220,
  stale_sentence: "Sentinel the quote changed after it was added.",
}) as Openable;
const note = evidence(2, {
  document_name: "Delivery note",
  content_type: "text/plain",
  file_text: "Sentinel text, 60 bytes.",
}) as Openable;

const args = (item: Openable) => ({ detail: storyCase({ evidence: [item] }), item });

type Handler = [RegExp, () => Response | Promise<Response>];
/** The API and the store for `item`, with `overrides` answering first. */
const answers =
  (item: EvidenceItem, overrides: Handler[] = []) =>
  () =>
    mockApi([
      ...overrides,
      [/GET .*\/renditions\/text/, () => textRendition("Sentinel laptops, 12 at 2,150.00.")],
      [/GET .*\/document-versions\//, () => documentVersion(item)],
      [/GET \/storage\/file/, quotePdf],
    ]);

const region = async () => within(await screen.findByRole("region", { name: /./ }));
/**
 * How long a story waits on a fresh PDFium start: its code served and its WebAssembly fetched and
 * compiled, about 15 s beside other suites, well inside the viewer's own `OPEN_DEADLINE_MS`.
 */
const PDFIUM_MS = 30_000;

/** The first page drawn, within the one PDFium budget. */
const firstPage = async (viewer: Awaited<ReturnType<typeof region>>) => {
  const until = Date.now() + PDFIUM_MS;
  const page = await viewer.findByRole("img", { name: "Page 1" }, { timeout: PDFIUM_MS });
  await waitFor(
    () => expect(page.querySelector("img")?.getBoundingClientRect().width).toBeGreaterThan(100),
    { timeout: Math.max(until - Date.now(), 5000) },
  );
  return page;
};
const couldNotShow = "This file could not be shown here. Download it to read it.";

const meta = {
  title: "Case/Document viewer",
  // Run after every other story, alone (vitest.config.ts): they draw PDFs, which is CPU-bound.
  tags: ["pdf"],
  component: DocumentViewer,
  parameters: { layout: "fullscreen", queries: caseQueries() },
  globals: wide,
  args: args(pdf),
  beforeEach: answers(pdf),
  decorators: [
    (Story) => (
      <div className="flex h-svh w-full flex-col">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DocumentViewer>;
export default meta;
type Story = StoryObj<typeof meta>;

/**
 * A PDF's pages, drawn by PDFium from the app's own copy, under the item's name and standing: its
 * zoom by button and by key, its page by number, its search with next and previous and the match
 * shown outlined, and rotate each do what they say.
 */
export const Pdf: Story = {
  name: "PDF",
  play: async ({ userEvent }) => {
    const viewer = await region();
    const heading = viewer.getByRole("heading", { name: "Laptop quote" });
    // Focus moves in an effect after the region commits.
    await waitFor(() => expect(heading).toHaveFocus());
    await expect(viewer.getByText("Sentinel the quote changed after it was added.")).toBeVisible();
    const page = await firstPage(viewer);
    await expect(viewer.getByRole("group", { name: "Pages of Laptop quote" })).toBeVisible();
    await expect(viewer.getByRole("textbox", { name: "Page" })).toHaveValue("1");
    await expect(viewer.getByText("/ 3")).toBeVisible();

    // Each icon's name, and its key where it has one, rest beside it.
    await userEvent.hover(viewer.getByRole("link", { name: "Close" }));
    const key = await screen.findByText("Esc");
    await waitFor(() => expect(key).toBeVisible());

    const zoom = viewer.getByRole("button", { name: /^Zoom, / });
    const percent = () => Number(zoom.textContent?.match(/(\d+)%/)?.[1]);
    // The page's width here is more than 100%, so it opens at 100%.
    await waitFor(() => expect(percent()).toBe(100));
    const zoomed = async (press: string, compare: "more" | "less") => {
      const before = percent();
      heading.focus();
      await userEvent.keyboard(press);
      await waitFor(() =>
        compare === "more"
          ? expect(percent()).toBeGreaterThan(before)
          : expect(percent()).toBeLessThan(before),
      );
    };
    await zoomed("+", "more");
    await zoomed("=", "more");
    await zoomed("-", "less");
    // With single-key shortcuts off (KB-7), "+" zooms nothing.
    setSingleKeys(false);
    try {
      const held = percent();
      heading.focus();
      await userEvent.keyboard("+");
      await new Promise((resolve) => setTimeout(resolve, 200));
      await expect(percent()).toBe(held);
    } finally {
      setSingleKeys(true);
    }
    const width = page.getBoundingClientRect().width;
    await userEvent.click(viewer.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(page.getBoundingClientRect().width).toBeGreaterThan(width));
    await userEvent.click(zoom);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Fit width" }));
    await waitFor(() => expect(percent()).toBeGreaterThan(100));

    // A page typed by its number is brought into view.
    const pageField = viewer.getByRole("textbox", { name: "Page" });
    await userEvent.click(pageField);
    await userEvent.keyboard("3{Enter}");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(pageField).toHaveValue("3"));

    // Ctrl or Cmd with F opens the search, as the icon does.
    heading.focus();
    await userEvent.keyboard(
      /Mac/.test(navigator.platform) ? "{Meta>}f{/Meta}" : "{Control>}f{/Control}",
    );
    const field = viewer.getByRole("searchbox", { name: "Search in the document" });
    await waitFor(() => expect(field).toHaveFocus());
    await userEvent.keyboard("{Escape}");
    await userEvent.click(viewer.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(viewer.getByRole("searchbox", { name: "Search in the document" })).toHaveFocus(),
    );
    await userEvent.type(viewer.getByRole("searchbox"), "warranty");
    await expect((await viewer.findAllByText("1 of 2"))[0]).toBeVisible();
    const outlined = () => document.querySelector("[data-active-match]")?.getBoundingClientRect();
    await waitFor(() => expect(outlined()).toBeDefined());
    const first = outlined();
    await userEvent.click(viewer.getByRole("button", { name: "Next match" }));
    await expect((await viewer.findAllByText("2 of 2"))[0]).toBeVisible();
    // The page follows the match once the viewer has scrolled to it.
    await waitFor(() => expect(viewer.getByRole("textbox", { name: "Page" })).toHaveValue("2"));
    await expect(document.querySelectorAll("[data-active-match]").length).toBeGreaterThan(0);
    await waitFor(() => expect(outlined()?.top).not.toBe(first?.top));
    await userEvent.click(viewer.getByRole("button", { name: "Previous match" }));
    await expect((await viewer.findAllByText("1 of 2"))[0]).toBeVisible();

    const upright = viewer.getByRole("img", { name: "Page 1" }).getBoundingClientRect();
    await expect(upright.height).toBeGreaterThan(upright.width);
    await userEvent.click(viewer.getByRole("button", { name: "Rotate clockwise" }));
    await waitFor(() => {
      const rotated = viewer.getByRole("img", { name: "Page 1" }).getBoundingClientRect();
      expect(rotated.width).toBeGreaterThan(rotated.height);
    });
  },
};

/** The extracted text, the pages' words for a reader who cannot see them, said to be that. */
export const TextView: Story = {
  name: "Text view",
  play: async ({ userEvent }) => {
    const viewer = await region();
    await userEvent.click(await viewer.findByRole("tab", { name: "Text" }));
    const text = await viewer.findByRole("region", { name: "Text of Laptop quote" });
    await expect(text).toHaveTextContent("Sentinel laptops, 12 at 2,150.00.");
    await expect(
      within(text).getByText("Text taken from the file. Layout and tables are not kept."),
    ).toBeVisible();
    await expect(viewer.getByRole("tab", { name: "Text" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(viewer.queryByRole("button", { name: "Search" })).toBeNull();
  },
};

/** A PDF with no text says so where the switch to its text would be. */
export const PdfWithoutText: Story = {
  name: "PDF without text",
  args: args({ ...pdf, has_text: false }),
  play: async () => {
    const viewer = await region();
    await firstPage(viewer);
    await expect(viewer.getByText("No text in this PDF")).toBeVisible();
    await expect(viewer.queryByRole("tab", { name: "Text" })).toBeNull();
  },
};

/** Another kind of file shows its text, with no pages to switch to and no note about layout. */
export const OtherKindWithText: Story = {
  name: "Not a PDF, with text",
  args: args(note),
  beforeEach: answers(note),
  play: async () => {
    const viewer = await region();
    const text = await viewer.findByRole("region", { name: "Text of Delivery note" });
    await expect(text).toHaveTextContent("Sentinel laptops, 12 at 2,150.00.");
    await expect(within(text).queryByText(/Layout and tables/)).toBeNull();
    await expect(viewer.queryByRole("tab", { name: "Text" })).toBeNull();
    await expect(viewer.getByRole("button", { name: "Download" })).toBeVisible();
  },
};

export const OtherKindWithoutText: Story = {
  name: "Not a PDF, without text",
  args: args({ ...note, has_text: false }),
  beforeEach: answers(note),
  play: async () => {
    const viewer = await region();
    await expect(
      await viewer.findByText("This file has no text to show. Download it to read it."),
    ).toBeVisible();
    await expect(viewer.getAllByRole("button", { name: "Download" })).toHaveLength(1);
  },
};

const requested: string[] = [];
const huge = { ...pdf, size_bytes: MAX_PDF_READ_BYTES + 1, has_text: false };

/** A PDF larger than the server reads is not fetched; it is offered as a download. */
export const TooLarge: Story = {
  name: "Too large to show",
  args: args(huge),
  beforeEach: () => {
    requested.length = 0;
    return mockApi([
      [
        /./,
        (request) => {
          requested.push(new URL(request.url).pathname);
          return json(404, {});
        },
      ],
    ]);
  },
  play: async () => {
    const viewer = await region();
    await expect(
      await viewer.findByText("This file is too large to show here. Download it to read it."),
    ).toBeVisible();
    await expect(viewer.getAllByRole("button", { name: "Download" })).toHaveLength(1);
    await expect(requested).toEqual([]);
  },
};

/**
 * While the file is on its way, one loading state says what is happening, in a status region that
 * is there, empty, before it says anything, so a screen reader hears it.
 */
export const Loading: Story = {
  beforeEach: answers(pdf, [[/GET \/storage\/file/, never]]),
  play: async () => {
    const viewer = await region();
    const status = viewer.getByRole("status");
    await expect(status).toHaveTextContent("");
    await waitFor(() => expect(status).toHaveTextContent("Opening the PDF"));
    await expect(viewer.getByRole("status")).toBe(status);
  },
};

let storageAnswers: Response[] = [];
let linkFails = 0;
/**
 * A file that cannot be fetched says so in place, with a way to try again; the toolbar's Download
 * is the way through. Once a try succeeds, focus is on the document's name, not lost with the
 * control.
 */
export const CouldNotRead: Story = {
  name: "File could not be read",
  beforeEach: () => {
    storageAnswers = [new Response("", { status: 403 })];
    // A read that fails for the network is tried once more by itself.
    linkFails = 2;
    return answers(pdf, [
      [
        /GET .*\/document-versions\//,
        () => {
          if (linkFails-- > 0) throw new TypeError("Failed to fetch");
          return documentVersion(pdf);
        },
      ],
      [/GET \/storage\/file/, () => storageAnswers.shift() ?? quotePdf()],
    ])();
  },
  play: async ({ userEvent }) => {
    const viewer = await region();
    const alert = await viewer.findByRole("alert", {}, { timeout: 10_000 });
    await expect(alert).toHaveTextContent(
      "The server could not be reached. Check your connection and try again.",
    );
    await expect(viewer.getAllByRole("button", { name: "Download" })).toHaveLength(1);
    await userEvent.click(viewer.getByRole("button", { name: "Try again" }));
    await expect(await viewer.findByRole("alert")).toHaveTextContent("The file could not be read.");
    await userEvent.click(viewer.getByRole("button", { name: "Try again" }));
    await firstPage(viewer);
    await expect(viewer.queryByRole("alert")).toBeNull();
    await waitFor(() =>
      expect(viewer.getByRole("heading", { name: "Laptop quote" })).toHaveFocus(),
    );
  },
};

/**
 * A read that finds the session over says so with a sign-in, and to try again, since there is
 * nothing to send.
 */
export const ReadAfterSignOut: Story = {
  name: "File read after the session ended",
  beforeEach: answers(pdf, [
    [
      /GET .*\/document-versions\//,
      () => json(401, failure("not_signed_in", "Sign in to continue.")),
    ],
  ]),
  play: async () => {
    const viewer = await region();
    const alert = await viewer.findByRole("alert");
    await expect(alert).toHaveTextContent("Your session ended. Sign in again, then try again.");
    await expect(viewer.getByRole("button", { name: "Try again" })).toBeVisible();
  },
};

/** The page is fitted to the view's width again as the view narrows, as a phone turned does. */
export const FittedAgainOnResize: Story = {
  name: "Fitted again on resize",
  play: async () => {
    const viewer = await region();
    const page = await firstPage(viewer);
    const view = viewer.getByRole("group", { name: "Pages of Laptop quote" });
    const frame = view.closest("section")?.parentElement as HTMLElement;
    frame.style.width = "390px";
    await waitFor(() =>
      expect(page.getBoundingClientRect().width).toBeLessThanOrEqual(view.clientWidth),
    );
    await expect(page.getBoundingClientRect().width).toBeGreaterThan(view.clientWidth - 48);
  },
};

let client: QueryClient | undefined;
function WithClient({ children }: { children: ReactNode }) {
  client = useQueryClient();
  return children;
}
let fileReads = 0;

let textReads = 0;
/**
 * A version's bytes and text never change: an invalidation of every read, as the event stream
 * makes when it reconnects, reads neither again, and a read of the file that fails later leaves
 * the pages shown.
 */
export const FileReadOnce: Story = {
  name: "File and text read once",
  decorators: [(Story) => <WithClient>{Story()}</WithClient>],
  beforeEach: () => {
    fileReads = 0;
    textReads = 0;
    storageAnswers = [];
    return answers(pdf, [
      [
        /GET \/storage\/file/,
        () => {
          fileReads++;
          return storageAnswers.shift() ?? quotePdf();
        },
      ],
      [
        /GET .*\/renditions\/text/,
        () => {
          textReads++;
          return textRendition("Sentinel laptops, 12 at 2,150.00.");
        },
      ],
    ])();
  },
  play: async ({ userEvent }) => {
    const viewer = await region();
    const page = await firstPage(viewer);
    await userEvent.click(viewer.getByRole("tab", { name: "Text" }));
    await viewer.findByRole("region", { name: "Text of Laptop quote" });
    // Every refetch the invalidation starts has answered by the time it resolves.
    await client?.invalidateQueries();
    await settled();
    await expect(fileReads).toBe(1);
    await expect(textReads).toBe(1);
    await userEvent.click(viewer.getByRole("tab", { name: "Pages" }));

    storageAnswers = [new Response("", { status: 403 })];
    const query = client
      ?.getQueryCache()
      .find({ queryKey: keys.documentFile(pdf.document_version_id) });
    await query?.fetch().catch(() => undefined);
    await expect(fileReads).toBe(2);
    await expect(query?.state.status).toBe("error");
    await expect(viewer.queryByRole("alert")).toBeNull();
    await expect(page).toBeVisible();
  },
};

/** Bytes that are not a PDF are refused by PDFium, and the viewer says so. */
export const NotAPdf: Story = {
  name: "File that is not a PDF",
  beforeEach: answers(pdf, [
    [/GET \/storage\/file/, () => new Response(new TextEncoder().encode("Not a PDF at all."))],
  ]),
  play: async () => {
    const viewer = await region();
    await expect(await viewer.findByText(couldNotShow, {}, { timeout: PDFIUM_MS })).toBeVisible();
    // The failure replaces the loading state: no spinner over it, and nothing still opening.
    await new Promise((resolve) => setTimeout(resolve, 600));
    await expect(viewer.queryByRole("status")).toBeNull();
    await expect(viewer.queryByText("Opening the PDF")).toBeNull();
    await expect(viewer.getAllByRole("button", { name: "Download" })).toHaveLength(1);
  },
};

let engines = { workers: new Set<Worker>(), blobs: new Set<string>() };
/** Watches the engines, `init` changing the message that starts PDFium; `deadline` shortens OPEN_DEADLINE_MS to 50 ms. */
const startingWith =
  (init?: Parameters<typeof watchEngines>[0], deadline = false) =>
  () => {
    answers(pdf)();
    const watched = watchEngines(init);
    engines = watched;
    const originalTimeout = window.setTimeout;
    if (deadline) {
      window.setTimeout = ((handler: TimerHandler, ms?: number, ...rest: unknown[]) =>
        originalTimeout(handler, ms === OPEN_DEADLINE_MS ? 50 : ms, ...rest)) as typeof setTimeout;
    }
    return () => {
      window.setTimeout = originalTimeout;
      watched.restore();
    };
  };
/** Given up, the engine has ended and its blob URLs are revoked. */
const ended = async () => {
  await waitFor(() => expect(engines.workers.size).toBe(0));
  await waitFor(() => expect([...engines.blobs]).toEqual([]));
};

/**
 * PDFium that cannot be fetched fails at once, heard on the worker, not at the 60-second deadline;
 * the wait here is long enough for a loaded machine and short enough to tell the two apart.
 */
export const EngineNotFound: Story = {
  name: "PDFium that cannot be fetched",
  beforeEach: startingWith((message) => ({
    ...message,
    wasmUrl: new URL("/missing/pdfium.wasm", window.location.href).href,
  })),
  play: async () => {
    const viewer = await region();
    await expect(await viewer.findByText(couldNotShow, {}, { timeout: 10_000 })).toBeVisible();
    await ended();
  },
};

/**
 * PDFium whose download never ends is given up at the deadline, which runs from the file's bytes
 * in hand, so the viewer's code, PDFium's start, and the open are all under it. The deadline is
 * shortened here.
 */
export const EngineStalled: Story = {
  name: "PDFium that never starts",
  beforeEach: startingWith(() => undefined, true),
  play: async () => {
    const viewer = await region();
    await expect(await viewer.findByText(couldNotShow, {}, { timeout: 5000 })).toBeVisible();
    await expect(viewer.queryByText("Opening the PDF")).toBeNull();
    await ended();
  },
};

/** A PDF of one blank page `width` by `height` points. */
function onePagePdf(width: number, height: number) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] >>`,
  ];
  let body = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const at = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const xref = body.length;
  const entries = offsets.map((at) => `${String(at).padStart(10, "0")} 00000 n \n`).join("");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

/**
 * The layer drawn under the tiles stays within about four megapixels however large the page: a
 * page of 200 by 140 inches, the largest a PDF allows, at 100%.
 */
export const HugePage: Story = {
  name: "Huge page",
  args: args({ ...pdf, has_text: false }),
  beforeEach: answers(pdf, [
    [/GET \/storage\/file/, () => new Response(onePagePdf(14_400, 10_080))],
  ]),
  play: async ({ userEvent }) => {
    const viewer = await region();
    await viewer.findByRole("img", { name: "Page 1" }, { timeout: PDFIUM_MS });
    await userEvent.click(viewer.getByRole("button", { name: /^Zoom, / }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "100%" }));
    const pixels = () => {
      const base = document.querySelector<HTMLImageElement>('img[data-layer="base"]');
      return base?.complete ? base.naturalWidth * base.naturalHeight : 0;
    };
    await waitFor(() => expect(pixels()).toBeGreaterThan(3_000_000), { timeout: 15_000 });
    await expect(pixels()).toBeLessThanOrEqual(4_000_000);
  },
};

/** A browser without WebAssembly is told so, and fetches nothing. */
export const WithoutWebAssembly: Story = {
  name: "Browser without WebAssembly",
  beforeEach: () => {
    requested.length = 0;
    answers(pdf, [
      [
        /GET \/storage\/file/,
        () => {
          requested.push("/storage/file");
          return json(404, {});
        },
      ],
    ])();
    const wasm = Object.getOwnPropertyDescriptor(globalThis, "WebAssembly");
    Object.defineProperty(globalThis, "WebAssembly", { value: undefined, configurable: true });
    return () => {
      if (wasm) Object.defineProperty(globalThis, "WebAssembly", wasm);
    };
  },
  play: async () => {
    const viewer = await region();
    await expect(
      await viewer.findByText("This browser cannot show a PDF here. Download it to read it."),
    ).toBeVisible();
    await expect(requested).toEqual([]);
  },
};

const northwind = {
  ...pdf,
  document_name: "Quote from Northwind Traders for twelve laptops",
  file_text: "Sentinel PDF, 45 KB, a quote in three pages with its terms.",
} as Openable;
const twoDocuments = {
  detail: storyCase({
    evidence: [northwind, note],
    decision_evidence_ids: [northwind.id, note.id],
  }),
  item: northwind,
};

/**
 * The whole screen on a phone, opening at the page's width: the document's name on a line of its
 * own, whole, and one row of controls at a thumb's size under it, the zoom menu holding rotate and
 * the way to the other documents, and the command palette's control, since the page header is
 * behind the document.
 */
export const Phone: Story = {
  name: "PDF on a phone",
  globals: { viewport: { value: "phone" } },
  args: twoDocuments,
  decorators: [
    (Story) => (
      <CommandPalette projects={[]} project={undefined}>
        <Story />
      </CommandPalette>
    ),
  ],
  play: async ({ userEvent }) => {
    const viewer = await region();
    const page = await firstPage(viewer);
    const name = viewer.getByRole("heading", { name: northwind.document_name });
    await expect(name).toBeVisible();
    await expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
    const controls = ["Zoom, ", "Search$", "Download", "Search or go to", "Close"].map((label) =>
      viewer.getByRole(label === "Close" ? "link" : "button", { name: new RegExp(`^${label}`) }),
    );
    controls.splice(2, 0, viewer.getByRole("tablist"));
    const middle = (element: HTMLElement) => {
      const { top, height } = element.getBoundingClientRect();
      return Math.round(top + height / 2);
    };
    await expect(new Set(controls.map(middle)).size).toBe(1);
    await expect(name.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      (controls[0] as HTMLElement).getBoundingClientRect().top,
    );
    for (const control of controls) {
      await expect(control.getBoundingClientRect().height).toBeGreaterThanOrEqual(40);
      await expect(control.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
    }
    // The switch's own triggers are the targets, each a thumb's size.
    for (const tab of viewer.getAllByRole("tab")) {
      const { height, width } = tab.getBoundingClientRect();
      await expect(height).toBeGreaterThanOrEqual(44);
      await expect(width).toBeGreaterThanOrEqual(44);
    }
    // At the page's width the letter-size quote fills the screen less its margins.
    const { width } = page.getBoundingClientRect();
    await expect(width).toBeGreaterThan(window.innerWidth - 48);
    await expect(width).toBeLessThanOrEqual(window.innerWidth);

    await userEvent.click(controls[0] as HTMLElement);
    const rotate = await screen.findByRole("menuitem", { name: "Rotate clockwise" });
    await waitFor(() => expect(rotate).toBeVisible());
    await expect(screen.getByRole("menuitem", { name: "Previous document" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(screen.getByRole("menuitem", { name: "Next document" })).not.toHaveAttribute(
      "aria-disabled",
    );
  },
};

/**
 * Every control whose tip shows a key names that key in `aria-keyshortcuts`, from the one binding,
 * so a screen reader hears the key a sighted reader sees (quality sweep ui A-6).
 */
export const TipKeysAreNamed: Story = {
  name: "Each tip's key is the control's aria-keyshortcuts",
  args: twoDocuments,
  play: async () => {
    const viewer = await region();
    await firstPage(viewer);
    const named: [string, "button" | "link", string][] = [
      ["Zoom in", "button", "+"],
      ["Zoom out", "button", "-"],
      ["Search", "button", "/"],
      ["Previous document", "button", "K"],
      ["Next document", "button", "J"],
      ["Close", "link", "Escape"],
    ];
    for (const [name, role, key] of named)
      await expect(viewer.getByRole(role, { name })).toHaveAttribute("aria-keyshortcuts", key);
  },
};

/**
 * On a phone, the zoom menu that holds the moves shows only with the pages; in the text, the
 * previous and next document are in the row.
 */
export const TextOnAPhone: Story = {
  name: "Text on a phone",
  globals: { viewport: { value: "phone" } },
  args: twoDocuments,
  play: async ({ userEvent }) => {
    const viewer = await region();
    await firstPage(viewer);
    await expect(viewer.queryByRole("button", { name: "Next document" })).toBeNull();
    await userEvent.click(viewer.getByRole("tab", { name: "Text" }));
    await expect(viewer.getByRole("button", { name: "Next document" })).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Previous document" })).toBeVisible();
  },
};

function Address() {
  const href = useRouterState({ select: (state) => state.location.href });
  return <output aria-label="Address">{decodeURIComponent(href)}</output>;
}

/**
 * J, K, the zoom keys, and "/" typed in a field are the field's: the document shown, its zoom, and
 * where focus is stay as they were.
 */
export const KeysInAField: Story = {
  name: "Keys typed in a field",
  args: twoDocuments,
  decorators: [
    (Story) => (
      <>
        <Story />
        <Address />
      </>
    ),
  ],
  play: async ({ userEvent }) => {
    const viewer = await region();
    await firstPage(viewer);
    const zoom = viewer.getByRole("button", { name: /^Zoom, / });
    const before = zoom.textContent;
    const pageField = viewer.getByRole("textbox", { name: "Page" });
    await userEvent.click(pageField);
    await userEvent.keyboard("jk+-=/");
    await expect(pageField).toHaveFocus();
    await expect(viewer.queryByRole("searchbox")).toBeNull();
    await userEvent.click(viewer.getByRole("button", { name: "Search" }));
    const field = viewer.getByRole("searchbox", { name: "Search in the document" });
    await userEvent.type(field, "jk+-=/");
    await expect(field).toHaveValue("jk+-=/");
    await settled();
    await expect(zoom.textContent).toBe(before);
    await expect(screen.getByRole("status", { name: "Address" })).not.toHaveTextContent("file=");
  },
};

const nameKeepsItsRoom: Story["play"] = async ({ userEvent }) => {
  const viewer = await region();
  await firstPage(viewer);
  const name = viewer.getByRole("heading", { name: northwind.document_name });
  const kind = viewer.getByText(northwind.file_text ?? "");
  await userEvent.click(viewer.getByRole("button", { name: "Search" }));
  await viewer.findByRole("searchbox", { name: "Search in the document" });
  await expect(name.getBoundingClientRect().width).toBeGreaterThanOrEqual(128);
  await expect(kind.getBoundingClientRect().width).toBeLessThan(kind.scrollWidth);
  const toolbar = name.closest(".border-b") as HTMLElement;
  await expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth);
};

/**
 * Beside the decision at 1280 px, 832 px, with the search open in the row, the document's name
 * keeps its room and the kind and size give way first.
 */
export const LongNameBesideSearch: Story = {
  name: "Long name beside the search",
  args: twoDocuments,
  decorators: [
    (Story) => (
      <div className="flex h-svh w-208 flex-col">
        <Story />
      </div>
    ),
  ],
  play: nameKeepsItsRoom,
};

/**
 * In the narrowest place a document takes beside the page, 512 px on a tablet with the sidebar
 * open, nothing leaves the row: zoom, rotate, and the moves are in the zoom menu, and the search
 * opens over the row, so the name keeps its room.
 */
export const LongNameInANarrowRow: Story = {
  name: "Long name in a narrow row",
  args: twoDocuments,
  decorators: [
    (Story) => (
      <div className="flex h-svh w-128 flex-col">
        <Story />
      </div>
    ),
  ],
  play: nameKeepsItsRoom,
};
