import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { formatDateTime } from "@/lib/format";
import { history } from "@/lib/tables";

/**
 * Every command applied to the case, in order, each in the engine's sentence; ids fold away. A read
 * that fails, the first or a later page, says so here and leaves the rest of the case.
 */
export function HistoryList({ detail }: { detail: CaseDetail }) {
  const { data, error, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery(
    history.infiniteListOptions({
      project_id: detail.case.project_id,
      case_id: detail.case.id,
      limit: 25,
    }),
  );
  if (!data) {
    return error ? (
      <ErrorMessage error={error} />
    ) : (
      <div aria-busy="true" className="flex flex-col divide-y">
        <span className="sr-only">Loading the history</span>
        {[0, 1, 2].map((n) => (
          <div key={n} className="flex flex-col gap-2 py-2.5">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-20" />
          </div>
        ))}
      </div>
    );
  }
  const rationales = new Map(detail.decisions.map((d) => [d.id, d.rationale]));
  return (
    <div className="flex flex-col gap-3">
      <ol className="flex flex-col divide-y">
        {data.pages
          .flatMap((page) => page.items)
          .map((entry) => (
            <HistoryRow
              key={entry.id}
              entry={entry}
              reason={entry.reason ?? (entry.decision_id && rationales.get(entry.decision_id))}
            />
          ))}
      </ol>
      {hasNextPage && (
        <Button
          variant="outline"
          onClick={() => void fetchNextPage()}
          disabled={isFetchingNextPage}
          aria-busy={isFetchingNextPage || undefined}
          touch
          className="w-fit"
        >
          {isFetchingNextPage ? "Loading" : "Show more"}
        </Button>
      )}
      {error && <ErrorMessage error={error} />}
    </div>
  );
}

function HistoryRow({
  entry,
  reason,
}: {
  entry: HistoryEntryPublic;
  reason: string | null | undefined;
}) {
  return (
    <li className="py-2.5 text-sm">
      <Collapsible className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <p className="min-w-0 flex-1 text-pretty max-md:basis-full">{entry.sentence}</p>
          <time dateTime={entry.occurred_at} className="text-xs text-muted-foreground">
            {formatDateTime(entry.occurred_at)}
          </time>
        </div>
        {reason && (
          <p className="text-pretty whitespace-pre-line text-muted-foreground wrap-anywhere">
            {reason}
          </p>
        )}
        <DisclosureTrigger>Identifiers</DisclosureTrigger>
        <CollapsibleContent>
          <dl className="mt-1 flex flex-col gap-1 font-mono text-xs text-muted-foreground">
            <Id term="Entry">{entry.id}</Id>
            <Id term="Sequence">{entry.sequence}</Id>
            <Id term="Transaction">{entry.xid}</Id>
            <Id term="Recorded">{entry.occurred_at}</Id>
            {entry.decision_id && <Id term="Decision">{entry.decision_id}</Id>}
            {entry.evidence_ids.length > 0 && (
              <Id term="Evidence">{entry.evidence_ids.join(" ")}</Id>
            )}
            {entry.policy_version_ids.length > 0 && (
              <Id term="Policy versions">{entry.policy_version_ids.join(" ")}</Id>
            )}
          </dl>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function Id({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex flex-col sm:flex-row sm:gap-3">
      <dt className="shrink-0 font-sans sm:w-28">{term}</dt>
      <dd className="min-w-0 select-all wrap-anywhere">{children}</dd>
    </div>
  );
}
