import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef } from "react";
import { Announcement } from "@/components/announcement";
import { type Action, bind, ESCAPE_RANK } from "@/lib/actions";
import { caseOptions } from "@/lib/case";
import { focusShown } from "@/lib/focus";
import { around } from "@/lib/work";

// My work and the Inbox from 1280 px: the list in a column of its own and the row chosen beside it,
// as Linear's Inbox (docs/client-architecture.md, My work and The Inbox).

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
  return (
    <div className="flex flex-col md:min-h-0 md:flex-1 xl:flex-row xl:overflow-hidden">
      {/* Outside both columns, so it speaks while either is hidden. */}
      <Announcement lines={lines} />
      <div
        className={cn(
          "flex flex-col md:min-h-0 md:flex-1",
          split && "xl:w-list xl:flex-none xl:border-r",
        )}
      >
        {list}
      </div>
      {split && (
        <div
          key={paneKey}
          className="max-xl:hidden xl:flex xl:min-w-0 xl:flex-1 xl:flex-col xl:overflow-y-auto"
        >
          {pane}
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
  const seen = useRef<{ row: T; before: T[] } | undefined>(undefined);
  useEffect(() => {
    if (selected) seen.current = { row: selected, before: shown };
  });
  const last = selected ? { row: selected, before: shown } : seen.current;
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
