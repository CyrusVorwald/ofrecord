import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useEffect, useMemo, useState } from "react";
import { Announcement } from "@/components/announcement";
import { type Action, bind, ESCAPE_RANK } from "@/lib/actions";
import { caseOptions } from "@/lib/case";
import { focusShown } from "@/lib/focus";
import { around } from "@/lib/work";

// My work and the Inbox from 1280 px: the list in a column of its own and the row chosen beside it,
// as Linear's Inbox (docs/client/lists.md, My work, and docs/client/inbox.md).

/**
 * Where a document opened from the pane shows: the list's column, which it takes while open, the
 * list kept mounted behind it so its row is there on Escape, and the pane narrowed to the list's
 * width beside it as the case page's rail; the shell is left as the reader left it (ST-6; the owner,
 * 22 October). Null outside a split view.
 */
export const DocumentColumn = createContext<{
  slot: HTMLElement | null;
  setOpen: (open: boolean) => void;
} | null>(null);

/**
 * The list beside the row chosen. The pane is keyed by the row, so a row newly chosen opens at its
 * own top, not where the last was scrolled; `split` false gives the list the width alone.
 */
export function SplitView({
  lines,
  list,
  pane,
  paneKey,
  split = true,
}: {
  lines: string[];
  list: ReactNode;
  pane: ReactNode;
  paneKey: string;
  split?: boolean;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [document, setDocument] = useState(false);
  const column = useMemo(() => ({ slot, setOpen: setDocument }), [slot]);
  const open = split && document;
  return (
    <div className="flex flex-col md:min-h-0 md:flex-1 xl:flex-row xl:overflow-hidden">
      {/* Outside both columns, so it speaks while either is hidden. */}
      <Announcement lines={lines} />
      <div
        className={cn(
          "flex flex-col md:min-h-0 md:flex-1",
          split && !open && "xl:w-list xl:flex-none xl:border-r",
          open && "xl:min-w-0 xl:border-r",
        )}
      >
        <div className={cn("flex flex-col md:min-h-0 md:flex-1", open && "xl:hidden")}>{list}</div>
        <div ref={setSlot} className={cn("hidden", open && "xl:flex xl:min-h-0 xl:flex-1")} />
      </div>
      {split && (
        <div
          key={paneKey}
          className={cn(
            "max-xl:hidden xl:flex xl:min-w-0 xl:flex-col xl:overflow-y-auto",
            open ? "xl:w-list xl:flex-none" : "xl:flex-1",
          )}
        >
          <DocumentColumn.Provider value={column}>{pane}</DocumentColumn.Provider>
        </div>
      )}
    </div>
  );
}

/**
 * The row the address chooses: `selected` while the list shows it, and `chosen` as it was last
 * shown once it leaves, so the pane never empties under the reader; `before`, the order shown then.
 */
export function useChoice<T extends { id: string }>(
  shown: T[],
  active: boolean,
  isChosen: (row: T) => boolean,
) {
  const selected = active ? shown.find(isChosen) : undefined;
  // The row last chosen and the order shown with it, kept in state as it changes: set only when
  // the row itself changes, so a new array of rows each render cannot loop.
  const [seen, setSeen] = useState<{ row: T; before: T[] } | undefined>(undefined);
  if (selected && seen?.row !== selected) setSeen({ row: selected, before: shown });
  const last = selected ? { row: selected, before: shown } : seen;
  const kept = last && isChosen(last.row) ? last : undefined;
  return { selected, chosen: kept?.row, before: kept?.before ?? [] };
}

/**
 * Reads ahead the cases of the rows within two of the one chosen, or of the first rows while none
 * is, so a key that moves the choice shows its case at once; each is read once a minute at most.
 */
export function usePrefetch<T>(
  rows: T[],
  selected: T | undefined,
  caseOf: (row: T) => { project_id: string; id: string } | null | undefined,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    for (const row of around(rows, selected ? rows.indexOf(selected) : 0)) {
      const c = caseOf(row);
      if (c) void queryClient.prefetchQuery(caseOptions(c.project_id, c.id));
    }
  });
}

/** Escape lets the row chosen go, once focus has left its pane, and leaves focus on its row. */
export const clearChoice = (
  row: { id: string } | undefined,
  choose: (row: undefined) => Promise<unknown>,
  rowId: (id: string) => string,
): Action => ({
  id: "clear-choice",
  label: "Let the row chosen go",
  key: bind("Escape"),
  rank: ESCAPE_RANK.chosen,
  scope: "page",
  kind: "focus",
  run: async () => {
    await choose(undefined);
    focusShown(row ? document.getElementById(rowId(row.id)) : null);
  },
});
