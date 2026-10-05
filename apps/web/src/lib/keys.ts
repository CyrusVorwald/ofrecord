import type { QueryFilters } from "@tanstack/react-query";

// Query keys, spelled here and nowhere else (keys.test.ts holds the rest of src to it).

type Params = Record<string, unknown>;

const underCaseOf = (params: Params) =>
  typeof params.case_id === "string" ? ["case", params.case_id] : [];

export const keys = {
  session: () => ["session"] as const,
  everyCase: () => ["case"] as const,
  /** Everything one case's page reads: the case, its lists, and its previews. */
  case: (id: string) => ["case", id] as const,
  caseDetail: (id: string) => ["case", id, "detail"] as const,
  casePreviews: (id: string) => ["case", id, "preview"] as const,
  casePreview: (id: string, command: string, body: Params) =>
    ["case", id, "preview", command, body] as const,
  /** A table's lists outside any case, or those whose parameters include `params`. */
  lists: (table: string, params: Params = {}) => [table, params] as const,
  list: (table: string, params: Params, paging: "all" | "pages") => [
    ...underCaseOf(params),
    table,
    params,
    paging,
  ],
  /** One process as `get-process` reads it, under the Project's processes so a saved version reaches it. */
  process: (projectId: string, processId: string) =>
    ["processes", { project_id: projectId, process_id: processId }, "detail"] as const,
  /** A draft's check, by the draft and its base, under the Project's processes so a saved version reaches it. */
  processCheck: (projectId: string, processId: string, definition: unknown, base: string | null) =>
    [
      "processes",
      { project_id: projectId, process_id: processId },
      "check",
      definition,
      base,
    ] as const,
  /** How many assignments wait on the reader, under the assignments so their invalidation reaches it. */
  waitingCount: () => ["assignments", { mine: true, status: "open" }, "count"] as const,
  /**
   * What an administration change makes stale: the members and their grants, the session's
   * permissions, and the projects, which a grant gives or takes.
   */
  administration: () => [
    keys.lists("members"),
    keys.lists("role-grants"),
    keys.session(),
    keys.lists("projects"),
  ],
  /** A version's bytes and its extracted text, which never change, so no event makes them stale. */
  documentFile: (id: string) => ["document-file", id] as const,
  textRendition: (id: string) => ["text-rendition", id] as const,
};

export const filters = {
  /** The lists under a case, less its detail and its previews. */
  caseLists: (id: string): QueryFilters => ({
    queryKey: keys.case(id),
    predicate: ({ queryKey: key }) => key[2] !== "detail" && key[2] !== "preview",
  }),
};
