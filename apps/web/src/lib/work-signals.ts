import type { AssignmentListItem } from "@ofrecord/schemas";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { createContext, useContext, useMemo } from "react";
import { apiFetch } from "./api";
import { keys } from "./keys";
import type { WorkSignals } from "./work";

/**
 * What My work marks on its rows (wave 7, IW-3, OWN-1), a read of its own beside them
 * (`list-work-signals`): what each case's Checks found and when each row last changed for the
 * reader. It changes with the case, not the assignment the change feed sends, so every change to
 * a case, and every command the reader applies, reads it again (`events.ts`, `command.ts`).
 */
const workSignalsQuery = (assignmentIds: string[]) =>
  queryOptions({
    queryKey: keys.lists("work-signals", { assignment_ids: assignmentIds }),
    queryFn: ({ signal }) =>
      apiFetch("list-work-signals", { assignment_ids: assignmentIds }, { signal }),
    enabled: assignmentIds.length > 0,
    staleTime: 0,
  });

/** A My work row's key, its case and requirement, which a row keeps whoever's assignment it shows. */
export const signalKey = (row: Pick<AssignmentListItem, "case_id" | "requirement_id">) =>
  `${row.case_id}/${row.requirement_id}`;

/** The signals of the assignments `rows`, by `signalKey`; none until the read answers. */
export function useWorkSignals(rows: AssignmentListItem[]): Record<string, WorkSignals> {
  const ids = useMemo(
    () =>
      rows
        .map((r) => r.id)
        .sort()
        .slice(0, 200),
    [rows],
  );
  const read = useQuery(workSignalsQuery(ids)).data?.signals;
  return useMemo(
    () =>
      Object.fromEntries(
        rows.flatMap((r) => {
          const found = read?.[r.id];
          return found ? [[signalKey(r), found] as const] : [];
        }),
      ),
    [rows, read],
  );
}

export const WorkSignalsContext = createContext<Record<string, WorkSignals>>({});

export const useSignals = () => useContext(WorkSignalsContext);
