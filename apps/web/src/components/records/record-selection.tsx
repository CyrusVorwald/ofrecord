import { UPDATE_RECORDS_MAX } from "@ofrecord/schemas/limits";
import { useEffect, useState } from "react";
import { pickedExportDetail, pickedExportRefused } from "@/components/cases/case-list-menu";
import { OFFLINE_REASON } from "@/components/command-button";
import { SelectedRows } from "@/components/selection/selected-rows";
import { type BarAction, barAction } from "@/components/selection/selection-bar";
import type { RowSelection } from "@/hooks/use-list-navigation";
import { ApiError } from "@/lib/api";
import { countedNames } from "@/lib/format";
import { fieldOfAttribute } from "@/lib/intake";
import { useOnline } from "@/lib/online";
import type { Attribute, RecordRow } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { RecordBulkEdit } from "./record-bulk-edit";

/** The bar's Edit, which the bulk edit opens above and gives focus back to. */
const EDIT_ID = "selection-bulk-edit";
const editControl = {
  get current() {
    return document.getElementById(EDIT_ID);
  },
};

/**
 * The records selected on a list and what may be done to all of them (records-lists RL-7), on the
 * case list's primitives (docs/client-architecture.md, Selection and bulk actions): the bar's Edit,
 * which sets one attribute on all of them, and Export CSV of them; in the palette on the rows
 * selected, as Linear's plural actions are, "Set Urgent…" for each attribute, which opens the same
 * edit on it, and Copy links. Records carry no decision, so the bar has no Decide on N.
 */
export function RecordSelection({
  rows,
  selection,
  hrefOf,
  names,
  attributes,
  mayEdit,
  onExport,
}: {
  rows: readonly RecordRow[];
  selection: RowSelection;
  hrefOf: (row: RecordRow) => string;
  names: { one: string; many: string };
  /** The Object's attributes, not archived. */
  attributes: readonly Attribute[];
  /** Whether the reader may change these records' values (`update-record` where they live). */
  mayEdit: boolean;
  onExport?: ((recordIds: readonly string[]) => Promise<unknown>) | undefined;
}) {
  const online = useOnline();
  const [editing, setEditing] = useState<{ attribute?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const picked = rows.filter((row) => selection.ids.has(row.id));
  const n = picked.length;
  // A record a change took out of the list, under its filter, leaves the selection too, so the
  // bar never counts what it cannot show (review N1).
  const pickedKey = picked.map((r) => r.id).join();
  useEffect(() => {
    if (selection.ids.size > (pickedKey ? pickedKey.split(",").length : 0))
      selection.only(pickedKey ? pickedKey.split(",") : []);
  }, [pickedKey, selection]);
  const what = countedNames(n, names);
  // A unique attribute is set on one record at a time, as the server keeps it.
  const fields = attributes
    .filter((a) => !a.archived_at && (!a.is_unique || n === 1))
    .map(fieldOfAttribute);
  const refusal = editRefusal(online, n, names);
  const edit = (attribute?: string) => () => setEditing(attribute ? { attribute } : {});
  const actions: BarAction[] = [
    ...(mayEdit && fields.length
      ? [
          barAction({
            id: "bulk-edit",
            label: "Edit…",
            keywords: ["edit", "set", "change", "update"],
            kind: "focus",
            opens: true,
            detail: `Set one attribute on ${what}`,
            ...(refusal ? { enabled: false, disabledReason: refusal } : {}),
            run: edit(),
          }),
        ]
      : []),
    ...(onExport
      ? [exportAction(n, what, online, busy, () => onExport(picked.map((row) => row.id)), setBusy)]
      : []),
  ];
  // "Set Urgent…" for each attribute, in the palette on the rows selected, as Linear's plural acts.
  // Listed while Edit is refused too, disabled with the same reason (review N3).
  const more: BarAction[] = mayEdit
    ? fields.map((f) =>
        barAction({
          id: `bulk-set:${f.slug}`,
          label: `Set ${f.label}…`,
          keywords: ["edit", "set", "change", f.label.toLowerCase()],
          kind: "focus",
          opens: true,
          ...(refusal ? { enabled: false, disabledReason: refusal } : {}),
          run: edit(f.slug),
        }),
      )
    : [];
  return (
    <>
      <SelectedRows
        selection={selection}
        count={n}
        noun={[names.one.toLowerCase(), names.many.toLowerCase()]}
        actions={actions}
        more={more}
        links={() => picked.map(hrefOf)}
      />
      {editing && (
        <RecordBulkEdit
          open
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
          anchor={editControl}
          records={picked}
          fields={fields}
          chosen={editing.attribute}
          names={names}
        />
      )}
    </>
  );
}

/** Why Edit cannot act on the rows selected now, or nothing. */
const editRefusal = (online: boolean, n: number, names: { many: string }) => {
  if (!online) return OFFLINE_REASON;
  if (n > UPDATE_RECORDS_MAX)
    return `Pick at most ${UPDATE_RECORDS_MAX} ${names.many.toLowerCase()} to edit at once.`;
  return undefined;
};

/** Why Export CSV cannot act on the rows selected now, or nothing. */
const exportRefusal = (online: boolean, busy: boolean, n: number) => {
  if (busy) return "Sending";
  if (!online) return OFFLINE_REASON;
  return pickedExportRefused(n);
};

/**
 * Export CSV of the rows selected, as the case list's bar offers it: server-confirmed, never
 * undone, nothing shown before the answer, a refusal said in a toast.
 */
function exportAction(
  n: number,
  what: string,
  online: boolean,
  busy: boolean,
  send: () => Promise<unknown>,
  setBusy: (busy: boolean) => void,
): BarAction {
  const refused = exportRefusal(online, busy, n);
  return barAction({
    id: "bulk-export",
    label: "Export CSV",
    keywords: ["csv", "spreadsheet", "download", "export"],
    kind: "soft",
    detail: pickedExportDetail(n) ?? `Export ${what} as CSV`,
    ...(refused ? { enabled: false, disabledReason: refused } : {}),
    run: async () => {
      setBusy(true);
      try {
        await send();
      } catch (error) {
        say(error instanceof ApiError ? error.message : "The export could not be made.");
      } finally {
        setBusy(false);
      }
    },
  });
}
