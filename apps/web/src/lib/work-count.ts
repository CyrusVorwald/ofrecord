import { queryOptions } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { keys } from "./keys";

/**
 * How many asks wait on the reader, all of them or those `due` overdue: My work's count beside the
 * Inbox's, in the sidebar, the phone's tab bar, and the Inbox's empty pane (wave 7, D-11). One row
 * read, its count the answer, read again with every change to a case (`everyUnfilteredCount`).
 */
export const workCount = (due?: "overdue") => {
  const params = { mine: true, ...(due ? { due } : {}) };
  return queryOptions({
    queryKey: keys.unfilteredCount("list-assignments", params),
    queryFn: async ({ signal }) =>
      (await apiFetch("list-assignments", { ...params, limit: 1 }, { signal })).total ?? 0,
  });
};
