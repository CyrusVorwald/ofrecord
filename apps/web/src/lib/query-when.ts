import type { QueryWhen } from "@ofrecord/schemas/query-check";
import { createContext, useContext } from "react";

// The instant and zone a list's relative dates count from (docs/client/lists.md, The case
// list, Views, and My work: the filter bar): the list's `as_of` or now, in the Organization calendar's zone its answer names, so a
// chip says the days "last 4 weeks" covers as the server counted them.

export const QueryWhenContext = createContext<QueryWhen | undefined>(undefined);

/** The list's instant and zone, once its first answer named the zone; else none, and no days are said. */
export const useQueryWhen = () => useContext(QueryWhenContext);

/** The `when` of a list read at `asOf`, or now, counted in `timeZone`. */
export const queryWhen = (asOf: string | undefined, timeZone: string | undefined) =>
  timeZone ? { at: asOf ? new Date(asOf) : new Date(), timeZone } : undefined;
