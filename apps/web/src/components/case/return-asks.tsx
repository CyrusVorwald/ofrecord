import { ASK_TEXT_MAX } from "@ofrecord/schemas/limits";
import { Checkbox } from "@ofrecord/ui/components/checkbox";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { useId, useState } from "react";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, TextareaField } from "@/components/fields";
import type { ReturnAsksState } from "@/lib/return-asks";

type Row = ReturnAsksState["rows"][number];

/**
 * What a Return asks the requester to fix, inside its layer under the reason (docs/client/
 * checks.md, Checks; docs/assisted-submission.md, Return asks). The rows shown first are
 * those ticked already ("Ask for this", or before) and those a Check found a concern about
 * (`flagged`), fixed as the layer opens, in the closed list's order; the rest wait under "More
 * asks (N)", which opens in place, so nothing moves as a suggestion arrives: a suggestion for a
 * folded row only changes that label (review S4). None is ticked but by the reviewer; a
 * suggestion is marked "Suggested", under its sentence. Then "Anything else to fix", a line each
 * in the reviewer's own words. A problem the decision's `error` finds at an ask shows under it; a
 * failure to suggest shows here.
 */
export function ReturnAsks({
  asks,
  error,
  flagged,
}: {
  asks: ReturnAsksState;
  error: unknown;
  /** The rows a Check found a concern about, by key. */
  flagged: (key: string) => boolean;
}) {
  const id = useId();
  // The rows that lead, fixed once the candidates are first shown in this layer.
  const [lead, setLead] = useState<ReadonlySet<string> | null>(null);
  if (lead === null && asks.rows.length > 0)
    setLead(new Set(asks.rows.filter((r) => r.ticked || flagged(r.key)).map((r) => r.key)));
  // The decision sends the ticked rows first, then the reviewer's own, each by its index there:
  // the rows as they were ticked when its answer came, so a row ticked or unticked since never
  // takes another's problem.
  const ticked = asks.rows.filter((r) => r.ticked).map((r) => r.key);
  const [sent, setSent] = useState({ error, ticked });
  if (sent.error !== error) setSent({ error, ticked });
  if (!asks.live) return null;
  const problemOf = (index: number) =>
    ["about", "check_run_id", "origin", "text"]
      .map((field) => problemAt(error, `asks.${index}.${field}`))
      .find(Boolean);
  const item = (row: Row) => {
    const at = sent.ticked.indexOf(row.key);
    return (
      <AskRow key={row.key} id={`${id}-${row.key}`} row={row} asks={asks}>
        {at >= 0 && row.ticked ? problemOf(at) : undefined}
      </AskRow>
    );
  };
  const first = asks.rows.filter((r) => lead?.has(r.key));
  const more = asks.rows.filter((r) => !lead?.has(r.key));
  const suggested = more.filter((r) => r.suggested).length;
  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-2 text-sm">
      <h3 id={`${id}-heading`} className="flex items-center gap-2 font-medium">
        Asks
        {asks.pending && <Spinner aria-hidden className="size-3.5 text-muted-foreground" />}
      </h3>
      <p aria-live="polite" className="min-h-5 text-pretty text-muted-foreground">
        {asks.line}
      </p>
      {first.length > 0 && <ul className="flex flex-col">{first.map(item)}</ul>}
      {more.length > 0 && (
        <Collapsible>
          <DisclosureTrigger>
            {suggested
              ? `More asks (${more.length}, ${suggested} suggested)`
              : `More asks (${more.length})`}
          </DisclosureTrigger>
          <CollapsibleContent>
            <ul className="flex flex-col pt-1">{more.map(item)}</ul>
          </CollapsibleContent>
        </Collapsible>
      )}
      {asks.error !== null && asks.error !== undefined && <ErrorMessage error={asks.error} />}
      <TextareaField
        id={`${id}-own`}
        label="Anything else to fix"
        description="One a line, in your own words."
        problem={problemOf(sent.ticked.length)}
        value={asks.own}
        maxLength={ASK_TEXT_MAX * 4}
        rows={2}
        onChange={(event) => asks.setOwn(event.target.value)}
      />
    </section>
  );
}

/** One candidate: its box, its sentence, "Suggested" under it when suggested, and its problem. */
function AskRow({
  id,
  row,
  asks,
  children,
}: {
  id: string;
  row: Row;
  asks: ReturnAsksState;
  children: string | undefined;
}) {
  return (
    <li className="flex items-start gap-2 py-1 pointer-coarse:min-h-11">
      <Checkbox
        id={id}
        checked={row.ticked}
        onCheckedChange={() => asks.toggle(row.key)}
        aria-describedby={row.suggested ? `${id}-suggested` : undefined}
        className="mt-0.5"
      />
      <div className="flex min-w-0 flex-col">
        <label htmlFor={id} className="text-pretty">
          {row.text}
        </label>
        {row.suggested && (
          <span id={`${id}-suggested`} className="text-xs text-muted-foreground">
            Suggested
          </span>
        )}
        {children && <span className="text-destructive">{children}</span>}
      </div>
    </li>
  );
}
