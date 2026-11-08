import { createPluginRegistration, type PluginRegistry } from "@embedpdf/core";
import { EmbedPDF, useDocumentState } from "@embedpdf/core/react";
import { createPdfiumEngine } from "@embedpdf/engines/pdfium-worker-engine";
import type { PdfEngine, Rect, Size } from "@embedpdf/models";
import wasmUrl from "@embedpdf/pdfium/pdfium.wasm?url";
import { DocumentManagerPluginPackage } from "@embedpdf/plugin-document-manager/react";
import {
  GlobalPointerProvider,
  InteractionManagerPluginPackage,
  PagePointerProvider,
} from "@embedpdf/plugin-interaction-manager/react";
import { RenderLayer, RenderPluginPackage } from "@embedpdf/plugin-render/react";
import { Rotate, RotatePluginPackage, useRotate } from "@embedpdf/plugin-rotate/react";
import {
  type PageLayout,
  Scroller,
  ScrollPluginPackage,
  type ScrollScope,
  useScroll,
  useScrollCapability,
} from "@embedpdf/plugin-scroll/react";
import { SearchLayer, SearchPluginPackage, useSearch } from "@embedpdf/plugin-search/react";
import {
  CopyToClipboard,
  SelectionPluginPackage,
  TextSelection,
  useSelectionCapability,
} from "@embedpdf/plugin-selection/react";
import { TilingLayer, TilingPluginPackage } from "@embedpdf/plugin-tiling/react";
import { Viewport, ViewportPluginPackage } from "@embedpdf/plugin-viewport/react";
import {
  useZoom,
  ZoomGestureWrapper,
  ZoomMode,
  ZoomPluginPackage,
} from "@embedpdf/plugin-zoom/react";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@ofrecord/ui/components/input-group";
import { Tip } from "@ofrecord/ui/components/tip";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  MinusIcon,
  PlusIcon,
  RotateCwSquareIcon,
  TextSearchIcon,
  XIcon,
} from "lucide-react";
import {
  type ClipboardEvent,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { KeyTip } from "@/components/key-tip";
import { SEARCH_KEY, ZOOM_IN_KEY, ZOOM_OUT_KEY } from "./viewer-keys";

/** What the host's own keys ask of the viewer. */
export interface PdfViewerHandle {
  zoomIn(): void;
  zoomOut(): void;
  /** Opens the search and puts focus in it. */
  find(): void;
}

/**
 * Where the viewer puts its controls in the host's toolbar: the page and the zoom, the search, and
 * rotate. Each is an element the host lays out, empty until the document opens.
 */
export interface PdfToolbarSlots {
  start: HTMLElement | null;
  search: HTMLElement | null;
  rotate: HTMLElement | null;
}

/**
 * PDFium in a worker of its own, from the app's own pdfium.wasm, with fallback fonts off so it
 * fetches nothing else. `onFail` hears a start that failed, which EmbedPDF ignores, leaving its
 * requests waiting for ever; it is heard on the worker EmbedPDF 2.15.1 keeps on its executor, and
 * without that worker only the host's deadline ends the wait. The blob URLs the engine makes for
 * its workers are revoked when it stops, which EmbedPDF does not do either.
 */
function startEngine(onFail: () => void) {
  const made: string[] = [];
  const createObjectURL = URL.createObjectURL;
  URL.createObjectURL = (blob) => {
    const url = createObjectURL.call(URL, blob);
    made.push(url);
    return url;
  };
  let engine: ReturnType<typeof createPdfiumEngine>;
  try {
    // The worker starts from a blob, which has no base URL.
    engine = createPdfiumEngine(new URL(wasmUrl, window.location.href).href, {
      fontFallback: null,
    });
  } finally {
    URL.createObjectURL = createObjectURL;
  }
  const worker = (engine as unknown as { executor?: { worker?: unknown } }).executor?.worker;
  const onMessage = ({ data }: MessageEvent) => {
    if (data?.type === "wasmError") onFail();
  };
  if (worker instanceof Worker) worker.addEventListener("message", onMessage);
  return {
    engine,
    stop: () => {
      if (worker instanceof Worker) worker.removeEventListener("message", onMessage);
      engine.destroy();
      for (const url of made) URL.revokeObjectURL(url);
    },
  };
}

/** How long PDFium stays started after the last document closes, for the next one to reuse. */
export const ENGINE_IDLE_MS = 20_000;

/**
 * The one PDFium every open document shares, as EmbedPDF advises one engine per app and pdf.js
 * reuses one worker: its WebAssembly is compiled once (the worker compiles from bytes, which the
 * browser never caches compiled), not per opening. Each opening holds it; the last to close leaves
 * it running `ENGINE_IDLE_MS` for the next, then it stops, its worker ended and blob URLs revoked.
 * One that never opened a document, or that failed to start, stops at once.
 */
interface Shared {
  engine: ReturnType<typeof createPdfiumEngine>;
  stop: () => void;
  users: number;
  opened: boolean;
  idle: ReturnType<typeof setTimeout> | undefined;
  failed: Set<() => void>;
}
let shared: Shared | null = null;

function end(entry: Shared) {
  clearTimeout(entry.idle);
  if (shared === entry) shared = null;
  entry.stop();
}

/** Ends the shared engine now, whoever holds it: for a story that counts the engines it starts. */
export function endPdfEngine() {
  if (shared) end(shared);
}

function acquireEngine(onFail: () => void) {
  if (!shared) {
    const entry: Shared = {
      engine: undefined as never,
      stop: () => {},
      users: 0,
      opened: false,
      idle: undefined,
      failed: new Set(),
    };
    const started = startEngine(() => {
      for (const fail of entry.failed) fail();
      end(entry);
    });
    entry.engine = started.engine;
    entry.stop = started.stop;
    shared = entry;
  }
  const entry = shared;
  clearTimeout(entry.idle);
  entry.users += 1;
  entry.failed.add(onFail);
  return {
    engine: entry.engine,
    opened: () => {
      entry.opened = true;
    },
    release: () => {
      entry.failed.delete(onFail);
      entry.users -= 1;
      if (entry.users > 0 || shared !== entry) return;
      if (!entry.opened) return end(entry);
      entry.idle = setTimeout(() => end(entry), ENGINE_IDLE_MS);
    },
  };
}

/** An item the host adds to the zoom menu: its label, and what it does if it can. */
export interface MenuItem {
  label: string;
  run: (() => void) | undefined;
}

/**
 * A PDF to read, drawn by PDFium in WebAssembly (EmbedPDF) through the shared engine
 * (`acquireEngine`), which starts with the first document and stops `ENGINE_IDLE_MS` after the
 * last viewer leaves: pages that scroll, zoom, rotate, and can be searched, with text that
 * selects and copies. `data` is the file's bytes. Its controls go into `slots`, and `menu` into
 * the zoom menu; it draws nothing until the document is open, then calls `onOpen`, which must
 * keep its identity. A file that will not open or an engine that cannot start throws to the
 * nearest error boundary.
 */
export function PdfViewer({
  data,
  name,
  slots,
  menu,
  onOpen,
  ref,
}: {
  data: ArrayBuffer;
  name: string;
  slots: PdfToolbarSlots;
  menu: MenuItem[];
  onOpen: () => void;
  ref?: Ref<PdfViewerHandle>;
}) {
  const [engine, setEngine] = useState<PdfEngine | null>(null);
  const [failed, setFailed] = useState(false);
  const opened = useRef<() => void>(() => {});
  // EmbedPDF's own teardown, which closes the document in the engine and leaves its promise
  // unawaited: the engine is released once it has settled, so ending the engine never cuts off
  // that close, which would reject with no one to hear it.
  const teardown = useRef<Promise<unknown>>(Promise.resolve());
  const heardTeardown = useCallback(async (registry: PluginRegistry) => {
    const destroy = registry.destroy.bind(registry);
    registry.destroy = () => {
      const done = destroy();
      teardown.current = done.catch(() => {});
      return done;
    };
  }, []);
  useEffect(() => {
    const held = acquireEngine(() => setFailed(true));
    opened.current = held.opened;
    setEngine(held.engine);
    // EmbedPDF, inside this viewer, tears down after this cleanup within the same commit.
    return () => queueMicrotask(() => void teardown.current.then(held.release));
  }, []);
  // Its identity kept, as `onOpen`'s, since the document hears it once it has loaded.
  const loaded = useCallback(() => {
    opened.current();
    onOpen();
  }, [onOpen]);
  const [plugins] = useState(() => [
    createPluginRegistration(DocumentManagerPluginPackage, {
      initialDocuments: [{ buffer: data, name }],
    }),
    createPluginRegistration(ViewportPluginPackage, { viewportGap: 16 }),
    createPluginRegistration(ScrollPluginPackage, { defaultPageGap: 16 }),
    createPluginRegistration(ZoomPluginPackage, {
      // The page's width, but no more than 100%, fitted again as the view resizes.
      defaultZoomLevel: ZoomMode.Automatic,
      minZoom: 0.25,
      maxZoom: 4,
    }),
    createPluginRegistration(RotatePluginPackage),
    createPluginRegistration(RenderPluginPackage),
    createPluginRegistration(TilingPluginPackage),
    createPluginRegistration(InteractionManagerPluginPackage),
    createPluginRegistration(SelectionPluginPackage, { marquee: { enabled: false } }),
    createPluginRegistration(SearchPluginPackage),
  ]);
  if (failed) throw new Error("The PDF engine could not start.");
  if (!engine) return null;
  return (
    <EmbedPDF engine={engine} plugins={plugins} onInitialized={heardTeardown}>
      {({ activeDocumentId }) =>
        activeDocumentId && (
          <Document
            documentId={activeDocumentId}
            name={name}
            slots={slots}
            menu={menu}
            onLoaded={loaded}
            handle={ref}
          />
        )
      }
    </EmbedPDF>
  );
}

function Document({
  documentId,
  name,
  slots,
  menu,
  onLoaded,
  handle,
}: {
  documentId: string;
  name: string;
  slots: PdfToolbarSlots;
  menu: MenuItem[];
  onLoaded: () => void;
  handle: Ref<PdfViewerHandle> | undefined;
}) {
  const state = useDocumentState(documentId);
  const { provides: selection } = useSelectionCapability();
  const { provides: zoom } = useZoom(documentId);
  const [searching, setSearching] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const open = state?.status === "loaded";
  useImperativeHandle(
    handle,
    () => ({
      zoomIn: () => zoom?.zoomIn(),
      zoomOut: () => zoom?.zoomOut(),
      find: () => {
        setSearching(true);
        searchInput.current?.focus();
      },
    }),
    [zoom],
  );
  useEffect(() => {
    if (open) onLoaded();
  }, [open, onLoaded]);
  if (state?.status === "error") {
    throw new Error("The file could not be opened as a PDF.");
  }
  if (!open) return null;

  // Selected PDF text is not the page's text, so a copy takes it from the engine.
  const onCopy = (event: ClipboardEvent) => {
    if (event.target instanceof HTMLInputElement || !selection?.getState(documentId).selection) {
      return;
    }
    event.preventDefault();
    selection.copyToClipboard(documentId);
  };

  return (
    <>
      {slots.start &&
        createPortal(
          <>
            <PagePosition documentId={documentId} />
            <Zoom documentId={documentId} menu={menu} />
          </>,
          slots.start,
        )}
      {slots.search &&
        createPortal(
          <Search
            documentId={documentId}
            open={searching}
            onOpenChange={setSearching}
            input={searchInput}
          />,
          slots.search,
        )}
      {slots.rotate && createPortal(<RotateButton documentId={documentId} />, slots.rotate)}
      <div onCopy={onCopy} className="h-full">
        <GlobalPointerProvider documentId={documentId} className="h-full">
          <Viewport
            documentId={documentId}
            tabIndex={0}
            role="group"
            aria-label={`Pages of ${name}`}
            className="bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            {/* Pinch, or Ctrl or Cmd with the wheel, zooms the document rather than the page. */}
            <ZoomGestureWrapper documentId={documentId}>
              <Scroller
                documentId={documentId}
                renderPage={(page) => <Page page={page} documentId={documentId} />}
              />
            </ZoomGestureWrapper>
          </Viewport>
        </GlobalPointerProvider>
        <CopyToClipboard />
      </div>
    </>
  );
}

/** About four megapixels: the most the low-resolution layer under the tiles draws for a page. */
const BASE_LAYER_PIXELS = 4_000_000;

/**
 * The scale the low-resolution layer is drawn at: the zoom, but no more than 1, and no more than
 * keeps a page of `size` points within `BASE_LAYER_PIXELS`, however large the page.
 */
export function baseLayerScale(size: Size, zoom: number): number {
  return Math.min(zoom, 1, Math.sqrt(BASE_LAYER_PIXELS / (size.width * size.height)));
}

/**
 * A page drawn as layers, in this order over its paper: the page at low resolution, sharp tiles
 * of what is in view, search matches with the active one outlined, then the reader's selection.
 */
function Page({ page, documentId }: { page: PageLayout; documentId: string }) {
  const state = useDocumentState(documentId);
  const pdfPage = state?.document?.pages[page.pageIndex];
  if (!state || !pdfPage) return null;
  const { pageIndex } = page;
  return (
    <Rotate documentId={documentId} pageIndex={pageIndex} className="bg-pdf-page shadow-sm">
      <PagePointerProvider
        documentId={documentId}
        pageIndex={pageIndex}
        role="img"
        aria-label={`Page ${page.pageNumber}`}
      >
        {/* The page is one image to assistive technology; the text view is its words. */}
        <div aria-hidden>
          <RenderLayer
            documentId={documentId}
            pageIndex={pageIndex}
            scale={baseLayerScale(pdfPage.size, state.scale)}
            dpr={1}
            data-layer="base"
            className="pointer-events-none absolute inset-0 size-full"
          />
          <TilingLayer
            documentId={documentId}
            pageIndex={pageIndex}
            className="pointer-events-none absolute inset-0"
          />
          <SearchLayer
            documentId={documentId}
            pageIndex={pageIndex}
            highlightColor="var(--pdf-search-match)"
            activeHighlightColor="var(--pdf-search-match-active)"
            className="absolute inset-0 mix-blend-multiply"
          />
          <ActiveMatch documentId={documentId} pageIndex={pageIndex} scale={state.scale} />
          <TextSelection
            documentId={documentId}
            pageIndex={pageIndex}
            background="var(--pdf-selection)"
          />
        </div>
      </PagePointerProvider>
    </Rotate>
  );
}

/** The active search match, outlined, so it stands apart from the others at a glance. */
function ActiveMatch({
  documentId,
  pageIndex,
  scale,
}: {
  documentId: string;
  pageIndex: number;
  scale: number;
}) {
  const { state } = useSearch(documentId);
  const match = state.active ? state.results[state.activeResultIndex] : undefined;
  if (match?.pageIndex !== pageIndex) return null;
  return mergeLineRects(match.rects).map((rect) => (
    <div
      key={`${rect.origin.x},${rect.origin.y}`}
      data-active-match
      className="pointer-events-none absolute rounded-xs outline-2 outline-offset-1 outline-pdf-search-match-outline"
      style={{
        left: rect.origin.x * scale,
        top: rect.origin.y * scale,
        width: rect.size.width * scale,
        height: rect.size.height * scale,
      }}
    />
  ));
}

/**
 * A match's rectangles with those beside each other on one line joined, since PDFium gives one
 * per run of glyphs and the outline is drawn around the words.
 */
export function mergeLineRects(rects: readonly Rect[]): Rect[] {
  const middle = (r: Rect) => r.origin.y + r.size.height / 2;
  const right = (r: Rect) => r.origin.x + r.size.width;
  const bottom = (r: Rect) => r.origin.y + r.size.height;
  const merged: Rect[] = [];
  for (const rect of [...rects].sort((a, b) => a.origin.x - b.origin.x)) {
    const at = merged.findLastIndex(
      (line) =>
        Math.abs(middle(line) - middle(rect)) < Math.min(line.size.height, rect.size.height) / 2,
    );
    const line = merged[at];
    // Beside: no wider apart than half a line's height, about a space.
    if (!line || rect.origin.x > right(line) + Math.min(line.size.height, rect.size.height) / 2) {
      merged.push(rect);
      continue;
    }
    const top = Math.min(line.origin.y, rect.origin.y);
    const width = Math.max(right(line), right(rect)) - line.origin.x;
    merged[at] = {
      origin: { x: line.origin.x, y: top },
      size: { width, height: Math.max(bottom(line), bottom(rect)) - top },
    };
  }
  return merged.sort((a, b) => a.origin.y - b.origin.y || a.origin.x - b.origin.x);
}

/** Brings a page into view: its top, or a rectangle on it a third of the way down the view. */
function revealPage(scroll: ScrollScope, pageIndex: number, rect?: Rect) {
  scroll.scrollToPage({
    pageNumber: pageIndex + 1,
    ...(rect ? { pageCoordinates: rect.origin, alignY: 33 } : {}),
    behavior: "instant",
  });
}

/** The page in view, as text that a press or focus makes a field to type another into. */
function PagePosition({ documentId }: { documentId: string }) {
  const { provides: scroll, state } = useScroll(documentId);
  const [draft, setDraft] = useState<string | null>(null);
  if (state.totalPages < 2) return null;
  const go = () => {
    const page = Number(draft);
    if (scroll && Number.isInteger(page) && page >= 1 && page <= state.totalPages) {
      revealPage(scroll, page - 1);
    }
    setDraft(null);
  };
  return (
    <div className="flex shrink-0 items-center text-sm text-muted-foreground tabular-nums max-md:hidden">
      <input
        aria-label="Page"
        inputMode="numeric"
        value={draft ?? String(state.currentPage)}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter") go();
          if (event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        className="field-sizing-content h-7 min-w-6 rounded-md border border-transparent bg-transparent px-1 text-center text-foreground outline-none hover:border-input focus:border-ring focus:ring-2 focus:ring-ring"
      />
      <span aria-hidden>/ {state.totalPages}</span>
      <span className="sr-only">of {state.totalPages}</span>
    </div>
  );
}

function Zoom({ documentId, menu }: { documentId: string; menu: MenuItem[] }) {
  const { provides: zoom, state } = useZoom(documentId);
  const { provides: rotate } = useRotate(documentId);
  return (
    // Marked, so the host shows its own moves while this menu, which holds them, is not shown.
    <div data-zoom className="flex shrink-0 items-center">
      <KeyTip label="Zoom out" bound={ZOOM_OUT_KEY}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom out"
          onClick={() => zoom?.zoomOut()}
          className="@max-2xl:hidden"
        >
          <MinusIcon aria-hidden />
        </Button>
      </KeyTip>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              touch
              className="w-14 tabular-nums pointer-coarse:px-0"
            >
              <span className="sr-only">Zoom, </span>
              {Math.round(state.currentZoomLevel * 100)}%
            </Button>
          }
        />
        <DropdownMenuContent align="start">
          <DropdownMenuItem onClick={() => zoom?.requestZoom(ZoomMode.FitWidth)}>
            Fit width
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => zoom?.requestZoom(ZoomMode.FitPage)}>
            Fit page
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => zoom?.requestZoom(1)}>100%</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => rotate?.rotateForward()}>
            <RotateCwSquareIcon aria-hidden />
            Rotate clockwise
          </DropdownMenuItem>
          {menu.length > 0 && <DropdownMenuSeparator />}
          {menu.map((item) => (
            <DropdownMenuItem key={item.label} disabled={!item.run} onClick={item.run}>
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <KeyTip label="Zoom in" bound={ZOOM_IN_KEY}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Zoom in"
          onClick={() => zoom?.zoomIn()}
          className="@max-2xl:hidden"
        >
          <PlusIcon aria-hidden />
        </Button>
      </KeyTip>
    </div>
  );
}

function RotateButton({ documentId }: { documentId: string }) {
  const { provides: rotate } = useRotate(documentId);
  return (
    <Tip label="Rotate clockwise">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Rotate clockwise"
        onClick={() => rotate?.rotateForward()}
        className="@max-2xl:hidden"
      >
        <RotateCwSquareIcon aria-hidden />
      </Button>
    </Tip>
  );
}

/**
 * Search as an icon that opens into a field. Text is found in every page a moment after the last
 * key, and the first match is shown; Enter goes to the next and Shift with Enter to the one
 * before. Escape clears the text, then closes the field.
 */
function Search({
  documentId,
  open,
  onOpenChange,
  input,
}: {
  documentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  input: RefObject<HTMLInputElement | null>;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  // Closing the field gives focus back to the icon that opened it.
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  if (!open) {
    return (
      <KeyTip label="Search" bound={SEARCH_KEY}>
        <Button
          ref={trigger}
          variant="ghost"
          size="icon-sm"
          aria-label="Search"
          onClick={() => onOpenChange(true)}
          touch
        >
          <TextSearchIcon aria-hidden />
        </Button>
      </KeyTip>
    );
  }
  return <SearchField documentId={documentId} input={input} onClose={() => onOpenChange(false)} />;
}

function SearchField({
  documentId,
  input,
  onClose,
}: {
  documentId: string;
  input: RefObject<HTMLInputElement | null>;
  onClose: () => void;
}) {
  const { provides: search, state } = useSearch(documentId);
  // The capability, not `useScroll`, whose scope is a new object on every render.
  const { provides: scrolling } = useScrollCapability();
  const [query, setQuery] = useState("");
  const [finding, setFinding] = useState(false);

  useEffect(() => {
    input.current?.focus();
  }, [input]);

  useEffect(() => {
    const scroll = scrolling?.forDocument(documentId);
    if (!search || !scroll) return;
    const text = query.trim();
    if (!text) {
      search.stopSearch();
      setFinding(false);
      return;
    }
    setFinding(true);
    let current = true;
    const timer = setTimeout(() => {
      search.startSearch();
      search.searchAllPages(text).wait(
        ({ results }) => {
          if (!current) return;
          setFinding(false);
          const first = results[0];
          if (first) {
            search.goToResult(0);
            revealPage(scroll, first.pageIndex, first.rects[0]);
          }
        },
        () => current && setFinding(false),
      );
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, search, scrolling, documentId]);

  // Closing the field takes its matches off the pages.
  useEffect(() => () => search?.stopSearch(), [search]);

  const move = (direction: 1 | -1) => {
    const scroll = scrolling?.forDocument(documentId);
    if (finding || !search || !scroll || state.total === 0) return;
    const index = direction === 1 ? search.nextResult() : search.previousResult();
    const match = state.results[index];
    if (match) revealPage(scroll, match.pageIndex, match.rects[0]);
  };
  const found = query.trim() !== "" && !finding;
  const count = state.total ? `${state.activeResultIndex + 1} of ${state.total}` : "No matches";

  return (
    <InputGroup className="w-64 min-w-48 bg-background pointer-coarse:h-11 @max-3xl:absolute @max-3xl:inset-x-2 @max-3xl:bottom-1.5 @max-3xl:z-10 @max-3xl:w-auto">
      <InputGroupAddon>
        <TextSearchIcon aria-hidden />
      </InputGroupAddon>
      <InputGroupInput
        ref={input}
        role="searchbox"
        enterKeyHint="search"
        aria-label="Search in the document"
        placeholder="Search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            move(event.shiftKey ? -1 : 1);
          } else if (event.key === "Escape") {
            event.preventDefault();
            if (query) setQuery("");
            else onClose();
          }
        }}
      />
      <span aria-live="polite" className="sr-only">
        {found ? count : ""}
      </span>
      <InputGroupAddon align="inline-end">
        {found && (
          <InputGroupText aria-hidden className="tabular-nums">
            {count}
          </InputGroupText>
        )}
        {found && state.total > 0 && (
          <>
            <InputGroupButton
              size="icon-xs"
              aria-label="Previous match"
              className="pointer-coarse:size-11"
              onClick={() => move(-1)}
            >
              <ChevronUpIcon aria-hidden />
            </InputGroupButton>
            <InputGroupButton
              size="icon-xs"
              aria-label="Next match"
              className="pointer-coarse:size-11"
              onClick={() => move(1)}
            >
              <ChevronDownIcon aria-hidden />
            </InputGroupButton>
          </>
        )}
        <InputGroupButton
          size="icon-xs"
          aria-label="Close search"
          className="pointer-coarse:size-11"
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </InputGroupButton>
      </InputGroupAddon>
    </InputGroup>
  );
}
