import { useQueryClient } from "@tanstack/react-query";
import { ListMenu } from "@/components/list-menu";
import type { Input } from "@/lib/api";
import { deliverExport } from "@/lib/list-export";
import { mayExport, useSession } from "@/lib/session";
import { useWrite } from "@/lib/writes";

/** The records list's own read as its export takes it: the same filter, search, order and columns. */
export function recordExportInput(
  input: Input<"list-records">,
  columns: readonly string[],
  listName: string,
): Input<"export-records"> {
  const { limit: _paged, cursor: _at, cases: _cases, ...list } = input;
  return { ...list, columns: [...columns], list_name: listName };
}

/**
 * A records list's menu (wave 7, RL-1): Export CSV of the list as shown, its name, then each
 * column the table shows, as Attio's view menu exports a view.
 */
export function RecordListMenu({
  projectId,
  names,
  input,
  columns,
  listName,
}: {
  /** The object's project, whose rows its list holds; none for an organization's object. */
  projectId?: string | null | undefined;
  names: { one: string; many: string };
  input: Input<"list-records">;
  /** The Attribute columns shown, by key, in the table's order. */
  columns: readonly string[];
  listName: string;
}) {
  const exportRecords = useWrite("export-records", { invalidates: [] });
  const queryClient = useQueryClient();
  // Its one item is Export CSV, absent for a role kept from exporting (owner, 27 October).
  if (!mayExport(useSession(), projectId ?? input.project_id)) return null;
  return (
    <ListMenu
      label={`${names.many} list actions`}
      group={names.many}
      items={[
        {
          id: "export-records",
          label: "Export CSV",
          paletteLabel: `Export ${names.many.toLowerCase()} as CSV`,
          keywords: ["csv", "spreadsheet", "download"],
          pending: "Exporting…",
          sends: true,
          run: () =>
            exportRecords
              .mutateAsync(recordExportInput(input, columns, listName))
              .then(deliverExport(queryClient, names)),
        },
      ]}
    />
  );
}
