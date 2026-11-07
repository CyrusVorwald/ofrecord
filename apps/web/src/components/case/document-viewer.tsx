import type { CaseDetail } from "@ofrecord/schemas";
import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { Tabs, TabsList, TabsTrigger } from "@ofrecord/ui/components/tabs";
import { useIsMobile } from "@ofrecord/ui/hooks/use-mobile";
import { cn } from "@ofrecord/ui/lib/utils";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { CatchBoundary, Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import {
  type KeyboardEvent,
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ErrorMessage } from "@/components/error-message";
import { KeyTip } from "@/components/key-tip";
import { SessionNotice } from "@/components/shell/app-shell";
import { PaletteButton } from "@/components/shell/command-palette";
import { ESCAPE_RANK, inGroup, singleKeysOn, useActions } from "@/lib/actions";
import type { CaseSearch } from "@/lib/case";
import {
  canOpen,
  drawsPages,
  fileOptions,
  type Openable,
  textOptions,
  useDownload,
  versionLink,
} from "@/lib/files";
import { DOCUMENT_HEADING, focusShown, navigationOpener } from "@/lib/focus";
import { overViewer } from "@/lib/over-viewer";
import { useAfter } from "@/lib/pending";
import { focusDecision } from "./decision-panel";
import { DownloadButton } from "./download-button";
import type { MenuItem, PdfToolbarSlots, PdfViewerHandle } from "./pdf-viewer";
import {
  CLOSE_KEY,
  NEXT_KEY,
  PREVIOUS_KEY,
  SEARCH_KEY,
  ZOOM_IN_KEY,
  ZOOM_OUT_KEY,
} from "./viewer-keys";

/** The PDF viewer's code, asked for as a PDF opens so it arrives while the file's bytes do. */
const loadPdfViewer = () => import("./pdf-viewer");
const PdfViewer = lazy(() => loadPdfViewer().then((m) => ({ default: m.PdfViewer })));

/** How long a PDF may take to open once its bytes are in hand (DECISIONS.md). */
export const OPEN_DEADLINE_MS = 60_000;

const editable = (target: EventTarget) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("input, textarea, select"));

/**
 * One evidence item's document, read in the page: a region in the case's place, beside the decision
 * from 1280 px, and the whole screen on a phone, where the page behind it is inert. A PDF shows its
 * pages, with its extracted text a press away; another kind shows its text. Previous and next move
 * through the evidence a decision cites. Escape or the close control goes back to the case, with
 * focus on the control that last opened it.
 */
export function DocumentViewer({ detail, item }: { detail: CaseDetail; item: Openable }) {
  const navigate = useNavigate();
  const search: CaseSearch = useSearch({ strict: false });
  const phone = useIsMobile();
  const region = useRef<HTMLElement>(null);

  const cited = detail.decision_evidence_ids.flatMap((id) => {
    const found = detail.evidence.find((e) => e.id === id);
    return found && canOpen(found) ? [found] : [];
  });
  const at = cited.findIndex((i) => i.id === item.id);
  const siblings =
    at >= 0 && cited.length > 1 ? { previous: cited[at - 1], next: cited[at + 1] } : undefined;
  const show = (to: Openable) =>
    void navigate({ to: ".", search: (prev) => ({ ...prev, file: to.id }), replace: true });
  const close = () => navigate({ to: ".", search: ({ file: _file, ...prev }) => prev });

  const requirement = search.tab
    ? undefined
    : detail.evaluation.requirements.find((r) => r.id === search.requirement);
  const decidable =
    requirement &&
    detail.evaluation.actions.some(
      (a) => a.command === "decide" && a.requirementId === requirement.id,
    );

  // In this order, so the page is no longer inert when focus goes back to it.
  useCoversPage(region, phone);
  useReturnFocus(item.id, region);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      void close();
      return;
    }
    if (editable(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!singleKeysOn()) return;
    const to = { j: siblings?.next, k: siblings?.previous }[event.key];
    if (to) {
      event.preventDefault();
      show(to);
    }
  };

  return (
    <section
      ref={region}
      aria-labelledby={DOCUMENT_HEADING}
      onKeyDown={onKeyDown}
      className="flex min-h-0 flex-1 flex-col bg-background max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-50"
      // On a phone it takes the screen below the Inbox bar, when one holds the top (`InboxBar`).
      style={{ top: "var(--inbox-bar, 0px)" }}
    >
      <ItemFile
        key={item.id}
        item={item}
        previous={siblings?.previous}
        next={siblings?.next}
        onShow={show}
        onClose={close}
      />
      {requirement && decidable && (
        <div className="hidden border-t p-2 @max-5xl/case:block">
          <Button
            variant="outline"
            touch
            className="w-full"
            onClick={async () => {
              await close();
              focusDecision();
            }}
          >
            Decide on {requirement.name}
          </Button>
        </div>
      )}
    </section>
  );
}

/**
 * On close, focus goes back to the control that last opened the document shown, or to the name
 * that opens it when that control is gone or the document was reached from the one before, by the
 * one rule (`focusShown`), unless something else has taken focus.
 */
function useReturnFocus(itemId: string, region: RefObject<HTMLElement | null>) {
  const opened = useRef<{ itemId: string; by: Element | null }>({ itemId, by: null });
  // Before the heading takes focus, so what has it now is what opened the document.
  useLayoutEffect(() => {
    const by = navigationOpener();
    const outside = by && by !== document.body && !region.current?.contains(by);
    opened.current = { itemId, by: outside ? by : null };
  }, [itemId, region]);
  useEffect(
    () => () => {
      if (document.activeElement !== document.body) return;
      const { itemId, by } = opened.current;
      focusShown(
        by instanceof HTMLElement && by.isConnected
          ? by
          : document.querySelector<HTMLElement>(`[data-file-link="${itemId}"]`),
      );
    },
    [],
  );
}

/**
 * On a phone the document covers the page: the rest of it is inert and does not scroll, but for a
 * bar held over it (`data-over-viewer`, the Inbox bar's Done, review S4), whose own subtree stays
 * live while what sits beside it goes inert.
 */
function useCoversPage(region: RefObject<HTMLElement | null>, phone: boolean) {
  useEffect(() => {
    const node = region.current;
    if (!phone || !node) return;
    const covered: HTMLElement[] = [];
    const over = overViewer();
    const cover = (element: HTMLElement) => {
      if (element.inert || over.includes(element)) return;
      if (!over.some((kept) => element.contains(kept))) {
        element.inert = true;
        covered.push(element);
        return;
      }
      for (const child of element.children) if (child instanceof HTMLElement) cover(child);
    };
    for (let at: HTMLElement = node; at !== document.body && at.parentElement; ) {
      const parent: HTMLElement = at.parentElement;
      for (const sibling of parent.children)
        if (sibling !== at && sibling instanceof HTMLElement) cover(sibling);
      at = parent;
    }
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      for (const element of covered) element.inert = false;
      root.style.overflow = overflow;
    };
  }, [region, phone]);
}

/**
 * The item's header and its file, from a fresh start for each item, and what the command palette
 * offers while it is open.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function ItemFile({
  item,
  previous,
  next,
  onShow,
  onClose,
}: {
  item: Openable;
  previous: Openable | undefined;
  next: Openable | undefined;
  onShow: (item: Openable) => void;
  onClose: () => unknown;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const viewer = useRef<PdfViewerHandle>(null);
  const download = useDownload();
  const pdf = item.content_type === "application/pdf";
  const [view, setView] = useState<"pages" | "text">("pages");
  const showing = pdf ? view : "text";
  const [start, setStart] = useState<HTMLElement | null>(null);
  const [searchSlot, setSearchSlot] = useState<HTMLElement | null>(null);
  const [rotate, setRotate] = useState<HTMLElement | null>(null);
  const slotClass = showing === "pages" ? "contents" : "hidden";
  const moves = previous || next;
  const siblings = siblingsOf(previous, next);
  const menu: MenuItem[] = moves
    ? siblings.map(({ label, to }) => ({ label, run: to && (() => onShow(to)) }))
    : [];

  useEffect(() => {
    heading.current?.focus();
  }, []);

  useActions(
    inGroup(item.document_name, [
      // Escape closes it from anywhere on the page, before a requirement open beside it.
      {
        id: "close",
        label: "Close document",
        keywords: ["escape"],
        key: CLOSE_KEY,
        rank: ESCAPE_RANK.document,
        kind: "focus",
        run: onClose,
      },
      ...siblingActions(siblings, onShow),
      downloadAction(item, download),
      ...viewActions(showing, pdf, item.has_text, setView, viewer),
    ]),
  );

  // The viewer's keys, while its pages show and nothing is being typed; Ctrl or Cmd with F always
  // finds.
  const onKeyDown = (event: KeyboardEvent) => {
    const pages = viewer.current;
    if (showing !== "pages" || !pages || event.altKey) return;
    const zoom = singleKey(event) ? viewerKeys(pages)[event.key] : undefined;
    const find =
      ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") ||
      (event.key === "/" && singleKey(event));
    if (find) pages.find();
    else if (zoom) zoom();
    else return;
    event.preventDefault();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the viewer's keys for the controls inside.
    <div onKeyDown={onKeyDown} className="flex min-h-0 flex-1 flex-col">
      {/* A narrow row, as beside the sidebar and the decision, keeps zoom, rotate, and the moves in
          the zoom menu while it shows, and the search opens over the row. */}
      <div className="group/row @container relative flex items-center gap-1 border-b px-2 py-1.5 max-md:flex-wrap">
        {moves && (
          <div
            className={cn(
              "flex shrink-0 items-center",
              showing === "pages" && "@max-2xl:group-has-[[data-zoom]]/row:hidden",
            )}
          >
            {siblings.map((sibling) => (
              <SiblingButton key={sibling.label} {...sibling} onShow={onShow} />
            ))}
          </div>
        )}
        {/* On a phone the name has a line of its own; wider, the kind and size give way first, and
            the name keeps about 8rem. */}
        <div className="flex min-w-36 items-baseline gap-2 px-1 max-md:order-first max-md:basis-full">
          <h2
            ref={heading}
            id={DOCUMENT_HEADING}
            tabIndex={-1}
            className="truncate text-sm font-medium outline-none"
          >
            {item.document_name}
          </h2>
          <p className="min-w-0 shrink-100 truncate text-xs text-muted-foreground max-md:hidden">
            {[item.file_text, item.version_text].filter(Boolean).join(" · ")}
          </p>
        </div>
        <span ref={setStart} className={slotClass} />
        <div className="flex-1" />
        <span ref={setSearchSlot} className={slotClass} />
        {pdf &&
          (item.has_text ? (
            <Tabs value={view} onValueChange={setView} className="shrink-0">
              <TabsList className="h-7 pointer-coarse:h-11 pointer-coarse:p-0">
                <TabsTrigger
                  value="pages"
                  id="document-pages"
                  aria-controls="document-view"
                  className="pointer-coarse:h-full pointer-coarse:min-w-11"
                >
                  Pages
                </TabsTrigger>
                <TabsTrigger
                  value="text"
                  id="document-text"
                  aria-controls="document-view"
                  className="pointer-coarse:h-full pointer-coarse:min-w-11"
                >
                  Text
                </TabsTrigger>
              </TabsList>
            </Tabs>
          ) : (
            <p className="shrink-0 px-1 text-xs text-muted-foreground">No text in this PDF</p>
          ))}
        <span ref={setRotate} className={slotClass} />
        <DownloadButton
          download={download}
          read={versionLink(item.document_version_id)}
          label="Download"
        />
        {/* The page header is behind the document on a phone, so its control is here too. */}
        <PaletteButton className="md:hidden" />
        <KeyTip label="Close" bound={CLOSE_KEY}>
          <Link
            to="."
            search={({ file: _file, ...prev }) => prev}
            aria-label="Close"
            className={buttonVariants({
              variant: "ghost",
              size: "icon-sm",
              touch: true,
            })}
          >
            <XIcon aria-hidden />
          </Link>
        </KeyTip>
      </div>
      {/* The page's own notice is behind the document on a phone. */}
      <SessionNotice className="md:hidden" />
      {(download.error || item.stale_sentence || item.superseded_sentence) && (
        <div className="flex flex-col gap-0.5 border-b px-4 py-2 text-sm">
          {download.error && <ErrorMessage error={download.error} />}
          {item.stale_sentence && <p className="text-pretty">{item.stale_sentence}</p>}
          {item.superseded_sentence && (
            <p className="text-pretty text-muted-foreground">{item.superseded_sentence}</p>
          )}
        </div>
      )}
      <div
        {...(pdf && item.has_text && { role: "tabpanel", "aria-labelledby": `document-${view}` })}
        id="document-view"
        className="relative min-h-0 flex-1"
      >
        {pdf && (
          <div className={cn("absolute inset-0", showing === "text" && "invisible")}>
            <PdfPages
              item={item}
              viewer={viewer}
              slots={{ start, search: searchSlot, rotate }}
              menu={menu}
            />
          </div>
        )}
        {showing === "text" &&
          (item.has_text ? <Text item={item} pdf={pdf} /> : <Problem message={noText} />)}
      </div>
    </div>
  );
}

const noText = "This file has no text to show. Download it to read it.";

/**
 * A single key the viewer hears ("/", "+", "=", "-"): typed alone, outside a field, while the person
 * has single keys on (KB-7).
 */
const singleKey = (event: KeyboardEvent) =>
  singleKeysOn() && !event.metaKey && !event.ctrlKey && !editable(event.target);

/** What "+", "=", and "-" do to the pages shown. */
const viewerKeys = (pages: { zoomIn: () => void; zoomOut: () => void }) =>
  ({ "+": pages.zoomIn, "=": pages.zoomIn, "-": pages.zoomOut }) as Record<string, () => void>;

/** The documents either side of the one open, each with its control's name, key, and icon. */
const siblingsOf = (previous: Openable | undefined, next: Openable | undefined) => [
  { label: "Previous document", to: previous, bound: PREVIOUS_KEY, Icon: ChevronUpIcon },
  { label: "Next document", to: next, bound: NEXT_KEY, Icon: ChevronDownIcon },
];

/** The moves to the documents beside this one there are, as actions, the next first. */
const siblingActions = (
  siblings: ReturnType<typeof siblingsOf>,
  onShow: (item: Openable) => void,
) =>
  siblings
    .toReversed()
    .flatMap(({ label, to, bound }) =>
      to ? [{ id: label, label, detail: to.document_name, key: bound, run: () => onShow(to) }] : [],
    );

/** Download, of the file itself. */
const downloadAction = (item: Openable, download: ReturnType<typeof useDownload>) => ({
  id: "download",
  label: "Download",
  detail: item.file_text ?? undefined,
  kind: "soft" as const,
  run: () => download.mutate(versionLink(item.document_version_id)),
});

/** What the view offers: a PDF's pages or its text, and, while the pages show, search and zoom. */
function viewActions(
  showing: "pages" | "text",
  pdf: boolean,
  hasText: boolean | null,
  setView: (view: "pages" | "text") => void,
  viewer: RefObject<PdfViewerHandle | null>,
) {
  return [
    ...(pdf && hasText
      ? [
          showing === "pages"
            ? { id: "text", label: "Show text", run: () => setView("text") }
            : { id: "pages", label: "Show pages", run: () => setView("pages") },
        ]
      : []),
    ...(showing === "pages"
      ? [
          {
            id: "search",
            label: "Search in the document",
            keywords: ["find"],
            key: SEARCH_KEY,
            kind: "focus" as const,
            run: () => viewer.current?.find(),
          },
          // Registered so the palette and "?" list them; the viewer's own keys press them
          // (review S11).
          {
            id: "zoom-in",
            label: "Zoom in",
            key: ZOOM_IN_KEY,
            run: () => viewer.current?.zoomIn(),
          },
          {
            id: "zoom-out",
            label: "Zoom out",
            key: ZOOM_OUT_KEY,
            run: () => viewer.current?.zoomOut(),
          },
        ]
      : []),
  ];
}

function SiblingButton({
  to,
  label,
  bound,
  Icon,
  onShow,
}: ReturnType<typeof siblingsOf>[number] & { onShow: (item: Openable) => void }) {
  return (
    <KeyTip label={label} bound={bound}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        disabled={!to}
        focusableWhenDisabled
        onClick={() => to && onShow(to)}
        touch
      >
        <Icon aria-hidden />
      </Button>
    </KeyTip>
  );
}

const Centered = ({ children }: { children: ReactNode }) => (
  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm">
    {children}
  </div>
);

/**
 * What stands in for the file; the toolbar's Download is the way through. A read that failed is
 * tried again through a fresh link; when that succeeds, the control that had focus is gone, and
 * focus goes to the document's name.
 */
function Problem({
  message,
  read,
}: {
  message?: string;
  read?: Pick<UseQueryResult, "error" | "isFetching" | "refetch">;
}) {
  // Only while the document stays open; closing it returns focus by its own rule.
  useEffect(
    () => () => {
      const open = document.getElementById(DOCUMENT_HEADING);
      if (open && document.activeElement === document.body) focusShown(null);
    },
    [],
  );
  return (
    <Centered>
      {message ? (
        <p className="max-w-sm text-pretty text-muted-foreground">{message}</p>
      ) : (
        <ErrorMessage error={read?.error} />
      )}
      {read && (
        <Button
          variant="outline"
          disabled={read.isFetching}
          focusableWhenDisabled
          aria-busy={read.isFetching || undefined}
          onClick={() => void read.refetch()}
          touch
        >
          {read.isFetching && <Spinner aria-hidden />}
          Try again
        </Button>
      )}
    </Centered>
  );
}

/**
 * What is being opened, said half a second in, so a quick open shows nothing. The status region is
 * there from the start and filled later, since a region added already filled is often not read.
 */
function Loading({ label }: { label: string }) {
  const shown = useAfter(500);
  return (
    <Centered>
      <div role="status" className="flex flex-col items-center gap-3 text-muted-foreground">
        {shown && (
          <>
            <Spinner aria-hidden className="size-5" />
            {label}
          </>
        )}
      </div>
    </Centered>
  );
}

const couldNotShow = "This file could not be shown here. Download it to read it.";

/**
 * A PDF's pages: its bytes read while the viewer's code loads, then PDFium started, then the
 * document opened, under one loading state that a failure replaces. A file larger than the server
 * reads is not fetched, and one not open `OPEN_DEADLINE_MS` after its bytes arrived is given up.
 */
function PdfPages({
  item,
  viewer,
  slots,
  menu,
}: {
  item: Openable;
  viewer: RefObject<PdfViewerHandle | null>;
  slots: PdfToolbarSlots;
  menu: MenuItem[];
}) {
  const versionId = item.document_version_id;
  const unshown = !drawsPages(item)
    ? "This file is too large to show here. Download it to read it."
    : typeof WebAssembly !== "object"
      ? "This browser cannot show a PDF here. Download it to read it."
      : undefined;
  const file = useQuery({ ...fileOptions(versionId), enabled: !unshown });
  const [open, setOpen] = useState(false);
  const opened = useCallback(() => setOpen(true), []);
  const bytes = file.data !== undefined;
  const late = useAfter(OPEN_DEADLINE_MS, bytes && !open);
  useEffect(() => {
    if (!unshown) void loadPdfViewer();
  }, [unshown]);

  if (unshown) return <Problem message={unshown} />;
  if (!file.data && file.error) return <Problem read={file} />;
  // Giving up unmounts the viewer, which ends its engine and revokes its blob URLs.
  if (late) return <Problem message={couldNotShow} />;
  return (
    <CatchBoundary
      getResetKey={() => versionId}
      errorComponent={() => <Problem message={couldNotShow} />}
    >
      {!open && <Loading label="Opening the PDF" />}
      {file.data && (
        <Suspense fallback={null}>
          <PdfViewer
            ref={viewer}
            data={file.data}
            name={item.document_name}
            slots={slots}
            menu={menu}
            onOpen={opened}
          />
        </Suspense>
      )}
    </CatchBoundary>
  );
}

/** The file's extracted text, the pages' words for anyone who cannot read their pixels. */
function Text({ item, pdf }: { item: Openable; pdf: boolean }) {
  const text = useQuery(textOptions(item.document_version_id));
  if (text.data === undefined) {
    return text.error ? <Problem read={text} /> : <Loading label="Opening the text" />;
  }
  if (!text.data) return <Problem message={noText} />;
  return (
    <section
      aria-label={`Text of ${item.document_name}`}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls is reached by keyboard.
      tabIndex={0}
      className="absolute inset-0 overflow-y-auto bg-background outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <div className="mx-auto flex max-w-prose flex-col gap-4 px-4 py-6">
        {pdf && (
          <p className="text-sm text-muted-foreground">
            Text taken from the file. Layout and tables are not kept.
          </p>
        )}
        <p className="text-base leading-relaxed whitespace-pre-wrap tabular-nums wrap-anywhere">
          {text.data}
        </p>
      </div>
    </section>
  );
}
