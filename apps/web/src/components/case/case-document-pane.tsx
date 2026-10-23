import type { CaseDetail } from "@ofrecord/schemas";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { lazy, Suspense, useContext, useEffect, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import { DocumentColumn } from "@/components/split-view";
import { canOpen } from "@/lib/files";
import { DECISION } from "./decision-panel";

// Loaded when a document first opens in a pane, as on the case page.
const DocumentViewer = lazy(() =>
  import("./document-viewer").then((m) => ({ default: m.DocumentViewer })),
);

/**
 * The document a list's pane has open beside its case (`file` in the address, as on the case page),
 * when the case holds it and it can be read in the page; and the way to close it.
 */
export function useOpenDocument(detail: CaseDetail | undefined) {
  const navigate = useNavigate();
  const fileId = useSearch({ strict: false, select: (search: { file?: string }) => search.file });
  const found = detail?.evidence.find((item) => item.id === fileId);
  return {
    file: found && canOpen(found) ? found : undefined,
    close: () =>
      void navigate({
        to: ".",
        search: ({ file: _file, ...prev }: Record<string, unknown>) => prev,
      }),
  };
}

/**
 * The one document viewer, opened from a list's pane: My work's and the Inbox's put it in the
 * list's column (`DocumentColumn`), the pane beside it keeping the case and its decision (NV-3),
 * and the shell as the reader left it (ST-6).
 */
export function PaneDocument({
  detail,
  file,
}: {
  detail: CaseDetail;
  file: NonNullable<ReturnType<typeof useOpenDocument>["file"]>;
}) {
  const column = useContext(DocumentColumn);
  useLayoutEffect(() => {
    if (!column) return;
    column.setOpen(true);
    return () => column.setOpen(false);
  }, [column]);
  // The pane narrows beside the document, so its decision is brought back into view (NV-3).
  useEffect(() => {
    if (!column?.slot) return;
    const frame = requestAnimationFrame(() =>
      document.getElementById(DECISION)?.scrollIntoView({ block: "nearest" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [column?.slot]);
  const viewer = (
    <Suspense fallback={null}>
      <DocumentViewer detail={detail} item={file} />
    </Suspense>
  );
  return column?.slot ? createPortal(viewer, column.slot) : viewer;
}
