import type { CaseListItem } from "@ofrecord/schemas";
import { SelectedRows } from "@/components/selection/selected-rows";
import type { RowSelection } from "@/hooks/use-list-navigation";
import { sortRows } from "@/lib/bulk";
import type { BulkRow } from "@/lib/bulk-decide";

/**
 * A case as the bulk decide panel shows it: its one requirement waiting on the reader, or none
 * where several wait, which the panel leaves out with why.
 */
const bulkRowOf = (row: CaseListItem): BulkRow => {
  const waiting = row.summary.open_requirements.filter((r) => r.waiting_on_you);
  const only = waiting.length === 1 ? waiting[0] : undefined;
  return {
    id: row.id,
    projectId: row.project_id,
    caseId: row.id,
    caseNumber: row.number,
    title: row.title,
    requirementId: only?.id,
    requirementName: only?.name,
    onBehalfOf: null,
    fact: undefined,
  };
};

/**
 * The cases selected on a Project's list and what may be done to all of them
 * (docs/client-architecture.md, Selection and bulk actions): Copy links, and Decide on N while
 * every case selected waits on the reader, which opens the bulk decide panel. A case's row carries
 * no claim or snooze, which are My work's.
 */
export function CaseSelection({
  rows,
  selection,
  hrefOf,
}: {
  rows: CaseListItem[];
  selection: RowSelection;
  hrefOf: (row: CaseListItem) => string;
}) {
  const picked = rows.filter((row) => selection.ids.has(row.id));
  const decide = sortRows(
    picked,
    (row) => row.number,
    (row) =>
      row.summary.open_requirements.some((r) => r.waiting_on_you)
        ? undefined
        : `Case ${row.number} does not wait on you.`,
  );
  return (
    <SelectedRows
      selection={selection}
      count={picked.length}
      actions={[]}
      links={() => picked.map(hrefOf)}
      decide={
        decide.ok.length
          ? { rows: () => picked.map(bulkRowOf), reason: decide.skipped[0]?.reason }
          : undefined
      }
    />
  );
}
