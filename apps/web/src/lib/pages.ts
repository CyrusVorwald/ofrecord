import type { PageDoc, ReferenceTargetKind } from "@ofrecord/schemas";
import { renderPageText } from "@ofrecord/schemas/page-text";
import { queryOptions } from "@tanstack/react-query";
import { apiFetch, type Output } from "./api";
import { keys, readFreshness } from "./keys";

/**
 * Pages on a case (ADR 0016; docs/client/pages.md, Pages and references): soft data read
 * from the server and saved as typed, a revision a moment after typing stops; Freeze waits for the
 * server.
 */

export type PageDetail = Output<"get-page">;
export type PageListItem = Output<"list-pages">["items"][number];
export type PageRevision = Output<"get-page-revision">;
export type CitedBy = Output<"list-cited-by">;
export type ReferenceTarget = Output<"list-reference-targets">["items"][number];

interface OnCase {
  project_id: string;
  case_id: string;
}

/**
 * The Outlines of a case's Process version (ADR 0016, section 7), which join New page by name and
 * which the assistant fills; read once, since a version never changes.
 */
export const outlinesOf = (projectId: string, processVersionId: string) =>
  queryOptions({
    queryKey: keys.outlines(processVersionId),
    queryFn: async ({ signal }) =>
      (
        await apiFetch(
          "get-process-version",
          { project_id: projectId, process_version_id: processVersionId },
          { signal },
        )
      ).definition.outlines ?? [],
    staleTime: Number.POSITIVE_INFINITY,
  });

export const pageList = (at: OnCase) =>
  queryOptions({
    queryKey: keys.pageList(at.case_id),
    queryFn: ({ signal }) => apiFetch("list-pages", { ...at, limit: 200 }, { signal }),
  });

export const pageOptions = (at: OnCase, pageId: string) =>
  queryOptions({
    queryKey: keys.page(at.case_id, pageId),
    queryFn: ({ signal }) => apiFetch("get-page", { ...at, page_id: pageId }, { signal }),
  });

export const revisionList = (at: OnCase, pageId: string) =>
  queryOptions({
    queryKey: keys.pageRevisions(at.case_id, pageId),
    queryFn: ({ signal }) =>
      apiFetch("list-page-revisions", { ...at, page_id: pageId, limit: 200 }, { signal }),
  });

export const revisionOptions = (at: OnCase, pageId: string, revisionId: string) =>
  queryOptions({
    queryKey: keys.pageRevision(at.case_id, pageId, revisionId),
    queryFn: ({ signal }) =>
      apiFetch(
        "get-page-revision",
        { ...at, page_id: pageId, revision_id: revisionId },
        { signal },
      ),
  });

export const citedByOptions = (kind: ReferenceTargetKind, id: string) =>
  queryOptions({
    queryKey: keys.citedBy(kind, id),
    queryFn: ({ signal }) =>
      apiFetch("list-cited-by", { target_kind: kind, target_id: id, limit: 50 }, { signal }),
  });

/** The case alone, as a read of the case's own sources takes it, whatever else `at` names. */
const caseOf = (at: OnCase): OnCase => ({ project_id: at.project_id, case_id: at.case_id });

export const referenceTargets = (at: OnCase, q: string) =>
  queryOptions({
    queryKey: keys.referenceTargets(at.case_id, { q }),
    queryFn: ({ signal }) =>
      apiFetch("list-reference-targets", { ...caseOf(at), ...(q ? { q } : {}) }, { signal }),
    staleTime: readFreshness.referenceTargets.ms,
  });

export const referenceTargetText = (at: OnCase, kind: ReferenceTargetKind, id: string) =>
  queryOptions({
    queryKey: keys.referenceTargets(at.case_id, { kind, id }),
    queryFn: ({ signal }) =>
      apiFetch(
        "get-reference-target",
        { ...caseOf(at), target_kind: kind, target_id: id },
        { signal },
      ),
    staleTime: readFreshness.referenceTargets.ms,
  });

/** SHA-256 of a page's text as it renders here, which Freeze holds the server's to. */
export async function textHashOf(doc: PageDoc): Promise<string> {
  const bytes = new TextEncoder().encode(renderPageText(doc));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The words a page kind is offered and shown by. */
export const pageKindLabels = {
  determination: "Determination",
  memo: "Memo",
  minutes: "Minutes",
  analysis: "Analysis",
} as const;

/** How long a page waits after typing stops before it saves (DECISIONS.md, ADR 0016 values). */
export const SAVE_AFTER_MS = 2_000;
