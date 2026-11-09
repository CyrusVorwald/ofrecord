import { cn } from "@ofrecord/ui/lib/utils";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActorName } from "@/components/actor-name";
import { CommandButton, type SentWrite } from "@/components/command-button";
import { Section } from "@/components/section";
import { ShowMore } from "@/components/show-more";
import { byDay, formatDateTime, formatTime } from "@/lib/format";
import { type PageRevisionRow, revisionList, revisionOptions } from "@/lib/pages";
import { PageChanges } from "./page-changes";

interface OnCase {
  project_id: string;
  case_id: string;
}

type Revision = PageRevisionRow;

/** What a revision was beside its text: a restore, a suggestion sent, a Freeze. */
function notes(r: Revision): string[] {
  return [
    ...(r.restored_from_number === null ? [] : [`Restored revision ${r.restored_from_number}`]),
    ...(r.draft_id === null ? [] : ["From a suggestion"]),
    ...(r.frozen_version_number === null ? [] : [`Frozen as version ${r.frozen_version_number}`]),
  ];
}

/**
 * A page's history (docs/client/pages.md, Pages and references), as Obsidian's file recovery
 * and Linear's document history show it: every revision with who saved it and when, under its day
 * ("Today", "Yesterday", "14 October 2026") as Linear's history groups; one chosen shows
 * what it changed from the one before, and Restore brings it back as a new revision.
 */
export function PageHistory({
  at,
  pageId,
  headId,
  mayRestore,
  restoring,
  onRestore,
}: {
  at: OnCase;
  pageId: string;
  headId: string | null;
  mayRestore: boolean;
  /** Restore's write: "Sending" while out, and its refusal under it. */
  restoring: SentWrite;
  onRestore: (revisionId: string) => void;
}) {
  const read = useInfiniteQuery(revisionList(at, pageId));
  const revisions = read.data?.pages.flatMap((p) => p.items);
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = chosen ?? revisions?.[0]?.id ?? null;
  const detail = useQuery({ ...revisionOptions(at, pageId, shown ?? ""), enabled: shown !== null });
  return (
    <Section title="History">
      <div className="flex flex-col gap-3">
        {byDay(revisions ?? [], (r) => r.created_at).map((day) => (
          <section key={day.heading} aria-label={day.heading} className="flex flex-col gap-0.5">
            <h3 className="px-2 text-xs font-medium text-muted-foreground">{day.heading}</h3>
            <ol className="flex flex-col gap-0.5">
              {day.items.map((r) => (
                <li key={r.id}>
                  <RevisionRow
                    revision={r}
                    current={r.id === headId}
                    chosen={r.id === shown}
                    onChoose={() => setChosen(r.id)}
                  />
                </li>
              ))}
            </ol>
          </section>
        ))}
        <ShowMore pages={read} />
      </div>
      {detail.data && (
        <div className="flex flex-col gap-3 border-t pt-3">
          <PageChanges changes={detail.data.changes} />
          {mayRestore && detail.data.id !== headId && (
            <CommandButton
              touch
              variant="outline"
              size="sm"
              className="self-start"
              write={restoring}
              onClick={() => onRestore(detail.data.id)}
            >
              Restore revision {detail.data.number}
            </CommandButton>
          )}
        </div>
      )}
    </Section>
  );
}

/** One revision: its number, whether it is the page now, its time, who saved it, and what it was. */
function RevisionRow({
  revision: r,
  current,
  chosen,
  onChoose,
}: {
  revision: Revision;
  current: boolean;
  chosen: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={chosen ? "true" : undefined}
      onClick={onChoose}
      className={cn(
        "flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left text-sm outline-none pointer-coarse:min-h-11",
        "hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:bg-accent",
      )}
    >
      <span className="flex w-full justify-between gap-2">
        <span>
          Revision {r.number}
          {current && <span className="text-muted-foreground"> · current</span>}
        </span>
        <time
          dateTime={r.created_at}
          title={formatDateTime(r.created_at)}
          className="text-xs text-muted-foreground tabular-nums"
        >
          {formatTime(r.created_at)}
        </time>
      </span>
      <span className="text-xs text-muted-foreground">
        <ActorName id={r.created_by_actor_id} />
        {notes(r).map((n) => ` · ${n}`)}
      </span>
    </button>
  );
}
