import type { QueryFilter } from "@ofrecord/schemas/query";
import { infiniteQueryOptions, type QueryClient } from "@tanstack/react-query";
import { apiFetch, type Output } from "@/lib/api";
import { isFilter } from "@/lib/case-list";
import { readInstant } from "@/lib/format";
import { keys } from "@/lib/keys";
import { isSignedOut } from "@/lib/session";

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

/** The lists of a subject: decisions, and requirements, which the list calls steps. */
export type SubjectOperation = "list-decisions" | "list-requirements";

/** One page of each subject's list, by its operation. */
interface SubjectPages {
  "list-decisions": Output<"list-decisions">;
  "list-requirements": Output<"list-requirements">;
}
export type SubjectPage<O extends SubjectOperation = SubjectOperation> = SubjectPages[O];

type PageInput = ReturnType<typeof subjectInput> & { cursor?: string };

/** Each list's read, so a list's page is typed by its operation without a cast. */
const readPage: {
  [K in SubjectOperation]: (input: PageInput, signal: AbortSignal) => Promise<SubjectPage<K>>;
} = {
  "list-decisions": (input, signal) => apiFetch("list-decisions", input, { signal }),
  "list-requirements": (input, signal) => apiFetch("list-requirements", input, { signal }),
};

const PAGE = 50;

/** A list's first read: its filter and instant, a page at a time. */
export const subjectInput = (projectId: string, search: SubjectSearch) => ({
  project_id: projectId,
  ...(search.filter ? { filter: search.filter } : {}),
  ...(search.as_of ? { as_of: search.as_of } : {}),
  limit: PAGE,
});

/** The pages of a list, as its route's loader reads the first and its page reads the rest. */
export function subjectListOptions<O extends SubjectOperation>(
  operation: O,
  projectId: string,
  search: SubjectSearch,
) {
  const input = subjectInput(projectId, search);
  return infiniteQueryOptions({
    queryKey: keys.subjectList(projectId, operation, input),
    queryFn: ({ pageParam, signal }) =>
      readPage[operation]({ ...input, ...(pageParam ? { cursor: pageParam } : {}) }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: SubjectPage<O>) => last.next_cursor ?? undefined,
    // A read the loader left failed shows its error, and only Try again or a change of filter
    // reads it again.
    retryOnMount: false,
  });
}

/**
 * A list route's loader: the first page read before the page shows; on a change of filter, read
 * while the list stays as it was, as the case list's. Any failure but an ended session, such as a
 * filter on a field that no longer exists, is left to the page, which shows its own error beside
 * Clear filters, and is not read again when the page mounts.
 */
export async function loadSubjectList(
  queryClient: QueryClient,
  operation: SubjectOperation,
  projectId: string,
  search: SubjectSearch,
  cause: "enter" | "stay" | "preload",
) {
  const list = subjectListOptions(operation, projectId, search);
  if (cause === "stay") return void queryClient.prefetchInfiniteQuery(list);
  await queryClient.ensureInfiniteQueryData(list).catch((error: unknown) => {
    // An ended session is the router's to send to sign in (router.tsx).
    if (isSignedOut(error)) throw error;
  });
}
