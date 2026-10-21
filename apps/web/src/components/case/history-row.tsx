import type { HistoryEntryPublic } from "@ofrecord/schemas";
import { identificationText } from "@ofrecord/schemas/identification";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { cn } from "@ofrecord/ui/lib/utils";
import { type ReactNode, useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ReasonText } from "@/components/pages/reason-text";
import { formatDateTime } from "@/lib/format";
import { withoutReason } from "@/lib/history-reason";

/**
 * One history entry, as the case's activity reads it (wave 7, CMP-4): its sentence and instant, the
 * reason given once, under it, with its citations drawn, and its identifiers behind the row's menu,
 * shown on hover or focus from 768 px as a comment's actions are, so they are one press away and
 * never a line under every row (product principle 9).
 */
export function HistoryRow({
  entry,
  reason,
  children,
}: {
  entry: HistoryEntryPublic;
  reason: string | null | undefined;
  /** What the row folds under it: the rest of its run. */
  children?: ReactNode;
}) {
  const [ids, setIds] = useState(false);
  return (
    <li className="group/row py-2.5 text-sm">
      <Collapsible open={ids} onOpenChange={setIds} className="flex flex-col gap-1">
        <EntryLine entry={entry} reason={reason}>
          <ActionsMenu
            label="Actions for this entry"
            onRow
            actions={[
              { label: ids ? "Hide identifiers" : "Show identifiers", run: () => setIds(!ids) },
            ]}
          />
        </EntryLine>
        <CollapsibleContent>
          <Identifiers entry={entry} />
        </CollapsibleContent>
        {children}
      </Collapsible>
    </li>
  );
}

/** The entry's sentence, less a trailing reason the line under it says, its instant, and `children`. */
function EntryLine({
  entry,
  reason,
  children,
}: {
  entry: HistoryEntryPublic;
  reason: string | null | undefined;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="flex flex-wrap items-start gap-x-3">
        <p className="min-w-0 flex-1 text-pretty max-md:basis-full">
          {reason ? withoutReason(entry.sentence, entry.reason) : entry.sentence}
        </p>
        <span className="flex shrink-0 items-center gap-1 max-md:w-full max-md:justify-between">
          <time dateTime={entry.occurred_at} className="text-xs text-muted-foreground">
            {formatDateTime(entry.occurred_at)}
          </time>
          {children && <span className="-my-1">{children}</span>}
        </span>
      </div>
      {reason && (
        <p className="text-pretty whitespace-pre-line text-muted-foreground wrap-anywhere">
          <ReasonText text={reason} />
        </p>
      )}
    </>
  );
}

/**
 * A run of one person's entries close together, as Linear's activity coalesces one person's
 * changes: its first entry, then "2 more", which opens the rest in place, each a row of its own with
 * its sentence, reason, and identifiers, so the history stays whole.
 */
export function HistoryRun({
  entries,
  reasonOf,
}: {
  entries: HistoryEntryPublic[];
  reasonOf: (entry: HistoryEntryPublic) => string | null | undefined;
}) {
  const [first, ...rest] = entries as [HistoryEntryPublic, ...HistoryEntryPublic[]];
  return (
    <HistoryRow entry={first} reason={reasonOf(first)}>
      <Collapsible className="flex flex-col">
        <DisclosureTrigger>{`${rest.length} more`}</DisclosureTrigger>
        <CollapsibleContent>
          <ol
            aria-label="The rest of the run"
            className="mt-1 ml-3 flex flex-col divide-y border-l pl-3"
          >
            {rest.map((entry) => (
              <HistoryRow key={entry.id} entry={entry} reason={reasonOf(entry)} />
            ))}
          </ol>
        </CollapsibleContent>
      </Collapsible>
    </HistoryRow>
  );
}

/** The entry's identifiers, monospaced, each selected whole. */
function Identifiers({ entry }: { entry: HistoryEntryPublic }) {
  return (
    <dl className="mt-1 flex flex-col gap-1 font-mono text-xs text-muted-foreground">
      <Id term="Entry">{entry.id}</Id>
      <Id term="Sequence">{entry.sequence}</Id>
      <Id term="Transaction">{entry.xid}</Id>
      <Id term="Recorded">{entry.occurred_at}</Id>
      <Id term="Channel">{entry.channel}</Id>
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
      {entry.evidence_ids.length > 0 && <Id term="Evidence">{entry.evidence_ids.join(" ")}</Id>}
      {entry.policy_version_ids.length > 0 && (
        <Id term="Policy versions">{entry.policy_version_ids.join(" ")}</Id>
      )}
    </dl>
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
