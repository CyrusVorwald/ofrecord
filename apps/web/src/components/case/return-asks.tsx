import { ASK_TEXT_MAX } from "@ofrecord/schemas/limits";
import { Spinner } from "@ofrecord/ui/components/spinner";
import { useId } from "react";
import { ErrorMessage } from "@/components/error-message";
import { Check, problemAt, TextareaField } from "@/components/fields";
import type { ReturnAsksState } from "@/lib/return-asks";

/**
 * What a Return asks the requester to fix, inside its layer under the reason (docs/client-
 * architecture.md, Checks (A); docs/assisted-submission.md, Return asks): the candidates, every one
 * a row to tick, none ticked but by the reviewer, a suggestion marked "Suggested" and left for
 * them to tick, in the closed list's order, so an answer that arrives moves no row; the server's
 * line once a reason asked for suggestions; then "Anything else to fix", a line each in the
 * reviewer's own words. The rows scroll inside the layer, so its field and its send stay put. A
 * problem the decision's `error` finds at an ask shows under it; a failure to suggest shows here.
 */
export function ReturnAsks({ asks, error }: { asks: ReturnAsksState; error: unknown }) {
  const id = useId();
  if (!asks.live) return null;
  // The decision sends the ticked rows first, then the reviewer's own, each by its index there.
  const ticked = asks.rows.filter((r) => r.ticked).map((r) => r.key);
  const problemOf = (index: number) =>
    ["about", "check_run_id", "origin", "text"]
      .map((field) => problemAt(error, `asks.${index}.${field}`))
      .find(Boolean);
  return (
    <section aria-labelledby={`${id}-heading`} className="flex min-h-0 flex-col gap-2 text-sm">
      <h3 id={`${id}-heading`} className="flex items-center gap-2 font-medium">
        Asks
        {asks.pending && <Spinner aria-hidden className="size-3.5 text-muted-foreground" />}
      </h3>
      <p aria-live="polite" className="min-h-5 text-pretty text-muted-foreground">
        {asks.line}
      </p>
      {asks.rows.length > 0 && (
        <ul className="-mx-1 flex max-h-48 flex-col overflow-y-auto px-1">
          {asks.rows.map((row) => {
            const at = ticked.indexOf(row.key);
            const problem = at >= 0 ? problemOf(at) : undefined;
            return (
              <li key={row.key} className="flex flex-col py-0.5">
                <Check
                  id={`${id}-${row.key}`}
                  label={row.text}
                  checked={row.ticked}
                  onChange={() => asks.toggle(row.key)}
                  description={row.suggested ? "Suggested" : undefined}
                />
                {problem && <span className="text-destructive">{problem}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {asks.error !== null && asks.error !== undefined && <ErrorMessage error={asks.error} />}
      <TextareaField
        id={`${id}-own`}
        label="Anything else to fix"
        description="One a line, in your own words."
        problem={problemOf(ticked.length)}
        value={asks.own}
        maxLength={ASK_TEXT_MAX * 4}
        rows={2}
        onChange={(event) => asks.setOwn(event.target.value)}
      />
    </section>
  );
}
