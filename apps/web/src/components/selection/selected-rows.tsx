import { useState } from "react";
import { DECIDE_KEY } from "@/components/case/decision-panel";
import { openPalette, PALETTE_KEY } from "@/components/shell/command-palette";
import type { RowSelection } from "@/hooks/use-list-navigation";
import { useActions } from "@/lib/actions";
import { copyLinks, type Sorted } from "@/lib/bulk";
import type { BulkRow } from "@/lib/bulk-decide";
import { counted } from "@/lib/format";
import { BulkDecide } from "./bulk-decide";
import { type BarAction, barAction, SelectionBar } from "./selection-bar";

/** "Decide on N…" for the rows `picked`, disabled with why while any of them, `sorted`, may not be. */
export const decideOn = <T,>(sorted: Sorted<T>, picked: T[], bulkRowOf: (row: T) => BulkRow) => ({
  rows: () => picked.map(bulkRowOf),
  reason: sorted.skipped[0]?.reason,
});

/**
 * What a list offers on its rows selected, as Linear's bar does (docs/client-architecture.md,
 * Selection and bulk actions): the bar holds how many, `actions`, "Decide on N…" where rows may be
 * decided on, disabled with
 * `decide.reason` when some may not be decided on, which opens the bulk decide panel, Actions,
 * which opens the palette on the rows selected, and Clear. `more`, and Copy links, which copies
 * each row's address (`links`), one a line, are the palette's and the keys', named for the rows
 * (`noun`, "4 cases") in the palette's chip. Once the panel closes, the rows that still need a look
 * stay selected. The bar shows from `minimum` rows selected, though the keys and the palette act on
 * the rows from the first.
 */
export function SelectedRows({
  selection,
  count,
  noun,
  minimum = 1,
  actions,
  more = [],
  links,
  decide,
}: {
  selection: RowSelection;
  count: number;
  noun: [string, string];
  minimum?: number;
  actions: BarAction[];
  more?: BarAction[];
  links: () => string[];
  /** Decide on N…, for rows a decision may be made on; none for records (records-lists RL-7). */
  decide?: { rows: () => BulkRow[]; reason: string | undefined } | undefined;
}) {
  const [deciding, setDeciding] = useState<BulkRow[] | undefined>(undefined);
  const target = counted(count, noun[0], noun[1]);
  const decideActions = decide
    ? [
        barAction({
          id: "bulk-decide",
          label: `Decide on ${count}…`,
          key: DECIDE_KEY,
          kind: "focus",
          opens: true,
          enabled: decide.reason === undefined,
          disabledReason: decide.reason,
          run: () => setDeciding(decide.rows()),
        }),
      ]
    : [];
  const copy = barAction({
    id: "bulk-copy-links",
    label: count === 1 ? "Copy link" : "Copy links",
    run: () => copyLinks(links()),
  });
  const registered = [...actions, ...decideActions, ...more, copy].map((a) => ({ ...a, target }));
  useActions(count > 0 ? registered : []);
  // The bar's own control for the palette, which the palette does not list.
  const palette = barAction({
    id: "bulk-actions",
    label: "Actions",
    key: PALETTE_KEY,
    kind: "focus",
    opens: true,
    run: openPalette,
  });
  return (
    <>
      <SelectionBar
        count={count >= minimum ? count : 0}
        actions={[...actions, ...decideActions, palette]}
        onClear={selection.clear}
      />
      {decide && (
        <BulkDecide
          rows={deciding ?? []}
          open={deciding !== undefined}
          onOpenChange={(open) => {
            if (!open) setDeciding(undefined);
          }}
          onClosed={(left) => selection.only(left)}
        />
      )}
    </>
  );
}
