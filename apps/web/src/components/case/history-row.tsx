import type { HistoryEntryPublic } from "@ofrecord/schemas";
import { identificationText } from "@ofrecord/schemas/identification";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { cn } from "@ofrecord/ui/lib/utils";
import type { ReactNode } from "react";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ReasonText } from "@/components/pages/reason-text";
import { formatDateTime } from "@/lib/format";

/** One history entry: its sentence and instant, the reason given, and its identifiers folded. */
export function HistoryRow({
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
            <ReasonText text={reason} />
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
            {entry.identification && (
              <Id term="Identified by" plain>
                {identificationText(
                  entry.identification.method,
                  entry.identification.provider,
                  entry.channel,
                )}
              </Id>
            )}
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

/** One identifier, monospaced and selected whole; `plain` for words, such as how a person was identified. */
function Id({ term, plain, children }: { term: string; plain?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col sm:flex-row sm:gap-3">
      <dt className="shrink-0 font-sans sm:w-28">{term}</dt>
      <dd className={cn("min-w-0 wrap-anywhere", plain ? "font-sans" : "select-all")}>
        {children}
      </dd>
    </div>
  );
}
