import { useState } from "react";
import { DECIDE_KEY } from "@/components/case/decision-panel";
import type { RowSelection } from "@/hooks/use-list-navigation";
import { useActions } from "@/lib/actions";
import { copyLinks } from "@/lib/bulk";
import type { BulkRow } from "@/lib/bulk-decide";
import { BulkDecide } from "./bulk-decide";
import { type BarAction, barAction, SelectionBar } from "./selection-bar";

/**
 * What a list offers on its rows selected: `actions` in the registry and the bar, Copy links,
 * which copies each row's address (`links`), one a line, then, where
 * `decide` gives the rows, "Decide on N…", disabled with `decide.reason` when some may not be
 * decided on, which opens the bulk decide panel. Once the panel closes, the rows that still need a
 * look stay selected.
 */
export function SelectedRows({
  selection,
  count,
  actions,
  links,
  decide,
  menu,
  onMenu,
}: {
  selection: RowSelection;
  count: number;
  actions: BarAction[];
  links: () => string[];
  decide?: { rows: () => BulkRow[]; reason: string | undefined } | undefined;
  menu?: string | undefined;
  onMenu?: (id: string | undefined) => void;
}) {
  const [deciding, setDeciding] = useState<BulkRow[] | undefined>(undefined);
  const copy = barAction({
    id: "bulk-copy-links",
    label: "Copy links",
    run: () => copyLinks(links()),
  });
  const all = decide
    ? [
        ...actions,
        copy,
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
    : [...actions, copy];
  useActions(count > 0 ? all : []);
  return (
    <>
      <SelectionBar
        count={count}
        actions={all}
        menu={menu}
        {...(onMenu ? { onMenu } : {})}
        onClear={selection.clear}
      />
      <BulkDecide
        rows={deciding ?? []}
        open={deciding !== undefined}
        onOpenChange={(open) => {
          if (!open) setDeciding(undefined);
        }}
        onClosed={(left) => selection.only(left)}
      />
    </>
  );
}
