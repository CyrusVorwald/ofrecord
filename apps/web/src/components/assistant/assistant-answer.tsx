import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { InlineConfirm } from "@/components/inline-confirm";
import { apiFetch } from "@/lib/api";
import {
  type CitedSource,
  type Scope,
  segmentsOf,
  sourceKinds,
  sourceSearch,
  type Turn,
  workedFor,
} from "@/lib/assistant";
import { uuidv7 } from "@/lib/ids";

/**
 * One answer of the assistant, as Claude shows a cited answer: its text, each cited run numbered
 * and opening its source by id, the sources listed under it, then the coverage note the server
 * wrote, the Drafts it made, and its work log folded under how long it worked. Labelled as the
 * assistant's: none of it is on the record until the reader sends something (ADR 0013, section 7).
 */
export function AssistantAnswer({
  turn,
  scope,
  projectSlug,
}: {
  turn: Turn;
  scope: Scope;
  /** The Project the panel is in; a source of another Project is named, not linked. */
  projectSlug: string;
}) {
  const segments = segmentsOf(turn.text, turn.citations);
  return (
    <article className="flex flex-col gap-2" aria-label="Answer from the assistant">
      <p className="text-xs font-medium text-muted-foreground">Assistant</p>
      <p className="text-sm text-pretty whitespace-pre-line">
        {segments.map((s, i) =>
          s.citation === null ? (
            <span key={`${i}-text`}>{s.text}</span>
          ) : (
            <span key={`${i}-cited`}>
              <span className="underline decoration-border underline-offset-4">{s.text}</span>
              <sup className="ms-0.5 text-xs text-muted-foreground">{s.citation + 1}</sup>
            </span>
          ),
        )}
      </p>
      {turn.citations.length > 0 && (
        <ol className="flex flex-col gap-1 text-xs text-muted-foreground">
          {turn.citations.map((c, i) => (
            <li key={`${c.start}-${c.end}`} className="flex gap-1.5">
              <span>{i + 1}.</span>
              <span className="flex flex-col">
                {c.sources.map((s) => (
                  <SourceLine
                    key={`${s.target_kind}-${s.target_id}`}
                    source={s}
                    scope={scope}
                    projectSlug={projectSlug}
                  />
                ))}
              </span>
            </li>
          ))}
        </ol>
      )}
      {turn.coverage && (
        <p className="text-xs text-pretty text-muted-foreground">{turn.coverage.sentence}</p>
      )}
      {turn.read_outside_text && (
        <p className="text-xs text-pretty text-muted-foreground">
          It read text from outside your organization, so anything it was asked to do waits for you.
        </p>
      )}
      {turn.drafts.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm">
          {turn.drafts.map((d) => (
            <li key={d.id}>
              Waiting for you:{" "}
              <Link
                to="/drafts/$draftId"
                params={{ draftId: d.id }}
                className="underline underline-offset-4"
              >
                {d.confirmation}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <WorkLog turn={turn} />
      {scope.kind === "case" && turn.share && <Share turn={turn} caseId={scope.case_id} />}
    </article>
  );
}

/**
 * A source by its kind and name, opening on its case where it has one; one of no case, such as a
 * Policy version, by its name alone; "Source unavailable" only when the reader can no longer read it.
 */
function SourceLine({
  source,
  scope,
  projectSlug,
}: {
  source: CitedSource;
  scope: Scope;
  projectSlug: string;
}) {
  const search = sourceSearch(source);
  const here = scope.kind === "case" ? source.project_id === scope.project_id : true;
  const name = `${sourceKinds[source.target_kind]}: ${source.label}`;
  const outside = source.outside_author
    ? `, written outside your organization by ${source.outside_author}`
    : "";
  if (source.standing === "unavailable") return <span>Source unavailable</span>;
  // Replaced since the answer read it: what replaced it, as ADR 0013 asks, beside the name cited.
  const since =
    source.standing === "superseded" ? `. ${source.newer_label ?? "Changed since"}` : "";
  // A Policy version or a Record is of no case: named where it stands, not unavailable (P2).
  if (!here || !search || !source.case_id) return <span>{`${name}${outside}${since}`}</span>;
  return (
    <span>
      <Link
        to="/projects/$projectSlug/cases/$caseId"
        params={{ projectSlug, caseId: source.case_id }}
        search={search}
        className="underline underline-offset-4"
      >
        {name}
      </Link>
      {outside}
      {since}
    </span>
  );
}

/** The work log, folded: each operation the turn called, as the server named it. */
function WorkLog({ turn }: { turn: Turn }) {
  if (turn.work_log.length === 0) return null;
  return (
    <Collapsible>
      <DisclosureTrigger>{workedFor(turn.worked_ms)}</DisclosureTrigger>
      <CollapsibleContent>
        <ul className="flex flex-col gap-0.5 pt-1 text-xs text-muted-foreground">
          {turn.work_log.map((entry, i) => (
            <li key={`${i}-${entry.operation}`}>{entry.sentence}</li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * "Share this answer" (Slack AI's check before sharing): the answer as the reader's own Comment on
 * the case, confirmed in place with who will read it, offered only when everything it cites is the
 * case's; otherwise what stops it.
 */
function Share({ turn, caseId }: { turn: Turn; caseId: string }) {
  const [asking, setAsking] = useState(false);
  const post = useMutation({
    mutationFn: () =>
      apiFetch(
        "create-comment",
        { id: uuidv7(), case_id: caseId, body: turn.text },
        { idempotencyKey: uuidv7() },
      ),
    onSuccess: () => setAsking(false),
  });
  if (!turn.share?.allowed)
    return <p className="text-xs text-pretty text-muted-foreground">{turn.share?.blocker}</p>;
  if (post.isSuccess)
    return <p className="text-xs text-muted-foreground">Shared as your comment.</p>;
  if (asking)
    return (
      <InlineConfirm
        text="Add this answer as your comment on the case. Everyone who can read the case will see it, as yours."
        action="Share"
        destructive={false}
        pending={post.isPending}
        error={post.error}
        onConfirm={() => post.mutate()}
        onCancel={() => setAsking(false)}
      />
    );
  return (
    <Button variant="ghost" size="sm" className="-ms-2 w-fit" touch onClick={() => setAsking(true)}>
      Share this answer
    </Button>
  );
}
