import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { ErrorMessage } from "@/components/error-message";
import { formatDateTime } from "@/lib/format";
import { history } from "@/lib/tables";

/**
 * Every command applied to the case, in order, each in the engine's sentence; ids fold away. A read
 * that fails says so here and leaves the rest of the case.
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
      <p className="text-sm text-muted-foreground">Loading</p>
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
          className="w-fit max-md:h-11 max-md:px-4 max-md:text-base"
        >
          {isFetchingNextPage ? "Loading" : "Show more"}
        </Button>
      )}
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
          <p className="min-w-0 flex-1 text-pretty">{entry.sentence}</p>
          <time dateTime={entry.occurred_at} className="text-xs text-muted-foreground">
            {formatDateTime(entry.occurred_at)}
          </time>
        </div>
        {reason && (
          <p className="text-pretty whitespace-pre-line text-muted-foreground wrap-anywhere">
            {reason}
          </p>
        )}
        <CollapsibleTrigger className="group flex w-fit items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11">
          Identifiers
          <ChevronRightIcon
            aria-hidden
            className="size-3.5 transition-transform group-data-panel-open:rotate-90"
          />
        </CollapsibleTrigger>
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
