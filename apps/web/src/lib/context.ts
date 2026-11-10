import { queryOptions } from "@tanstack/react-query";
import type { Output } from "./api";
import { everyPage } from "./collections";
import { keys } from "./keys";

/**
 * What is connected to a case from the apps people use (ADR 0016, section 1; docs/client-architecture.md,
 * Context): soft data, read from the server, linked and unlinked without the case's lock.
 */
export type ContextItem = Output<"list-case-context">["items"][number];

interface OnCase {
  project_id: string;
  case_id: string;
}

export const contextList = (at: OnCase) =>
  queryOptions({
    queryKey: keys.context(at.case_id),
    queryFn: ({ signal }) => everyPage("list-case-context", at, signal),
  });
