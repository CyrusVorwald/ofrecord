import { cn } from "@ofrecord/ui/lib/utils";
import type { ReactNode } from "react";

/** A line of a held list: its text, and how it is drawn. */
export interface HeldLine {
  key: string;
  text: string;
  /** Said before the text, as "Blocks saving:" leads a blocking finding. */
  lead?: string | undefined;
  muted?: boolean | undefined;
}

/**
 * A short list at the head of the process editor's side panel, held to two lines' height whatever
 * it holds (review S9, R2-B1), so a line arriving, wrapping, or going as the part's name is typed
 * moves no field under it (ST-1, A20): the first two lines, each cut to one line, or past two the
 * first and "And N more" naming where the rest are; every line is read out all the same. Not a
 * landmark: the rail's sections are, and this is the open part's share of one.
 */
export function HeldLines({
  title,
  lines,
  empty,
  rest,
}: {
  title: string;
  lines: HeldLine[];
  /** What the list says when it holds nothing. */
  empty: string;
  /** Where the lines past the first are, as "in the rail's report". */
  rest: string;
}) {
  const shown = lines.length > 2 ? 1 : 2;
  const line = (l: HeldLine, i: number): ReactNode => (
    <li
      key={l.key}
      title={l.text}
      // A lone line may take both lines, so a finding keeps its point (spot check R3-3).
      className={cn(
        lines.length === 1 ? "line-clamp-2" : "truncate",
        i >= shown && "sr-only",
        !l.muted && "text-foreground",
      )}
    >
      {l.lead && <span className="font-medium">{l.lead} </span>}
      {l.text}
    </li>
  );
  return (
    <div className="flex flex-col gap-1 text-muted-foreground">
      <h3 className="text-xs font-medium">{title}</h3>
      <ul aria-label={title} className="relative flex h-10 flex-col overflow-hidden text-sm">
        {lines.length === 0 && <li className="truncate">{empty}</li>}
        {lines.map(line)}
        {lines.length > 2 && (
          <li aria-hidden className="truncate">
            And {lines.length - 1} more, {rest}.
          </li>
        )}
      </ul>
    </div>
  );
}
