import { ErrorMessage } from "@/components/error-message";
import type { useLiveChecks } from "@/lib/live-checks";

/**
 * The form's Checks above Start case (docs/client-architecture.md, Checks (A)): the server's
 * summary, read out as it changes, each run with a sentence under its Check's name, and a failure.
 */
export function CheckList({
  summary,
  runs,
  error,
}: NonNullable<ReturnType<typeof useLiveChecks>["list"]>) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p aria-live="polite" className="text-pretty empty:hidden">
        {summary}
      </p>
      {runs.length > 0 && (
        <ul className="flex flex-col gap-2">
          {runs.map((run) => (
            <li key={run.id} className="flex flex-col text-pretty">
              <span className="text-muted-foreground">{run.check_name}</span>
              <span>{run.requester_sentence}</span>
            </li>
          ))}
        </ul>
      )}
      {error ? <ErrorMessage error={error} /> : null}
    </div>
  );
}
