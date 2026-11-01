import type { QueryFilter } from "@ofrecord/schemas/query";
import { isFilter } from "@/lib/case-list";
import { readInstant } from "@/lib/format";

/** A list's address: its filter over the subject, and its instant. */
export interface SubjectSearch {
  filter?: QueryFilter | undefined;
  as_of?: string | undefined;
}

/** Reads a list's address: a filter of the case query's shape, and an instant, each dropped where it is not one. */
export const readSubjectSearch = (search: Record<string, unknown>): SubjectSearch => ({
  filter: isFilter(search.filter) ? search.filter : undefined,
  as_of: readInstant(search.as_of),
});
