import { SOURCE_UNAVAILABLE } from "@ofrecord/schemas/page-text";
import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { CitationLink } from "@/components/citation-link";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { type CitedSource, type Scope, segmentsOf, type Turn, workedFor } from "@/lib/assistant";
import { citationKinds } from "@/lib/citations";
import { offsetWords } from "@/lib/meetings";
import { pendingRow } from "@/lib/pending-comment";
import { useSession } from "@/lib/session";
import { commentList } from "@/lib/tables";
import { useRoundKey, useWrite } from "@/lib/writes";

/**
 * One answer of the assistant, as Claude shows a cited answer: its text, each cited run numbered
 * and opening its source by id, the sources listed under it, then the coverage note the server
 * wrote, the Drafts it made, and its work log folded under how long it worked. Labelled as the
 * assistant's: none of it is on the record until the reader sends something (ADR 0013, section 7).
 */
export function AssistantAnswer({ turn, scope }: { turn: Turn; scope: Scope }) {
  const segments = segmentsOf(turn.text, turn.citations);
  return (
    <article className="flex flex-col gap-2" aria-label="Answer from the assistant">
      <p className="text-xs font-medium text-muted-foreground">Assistant</p>
      <p className="text-sm text-pretty whitespace-pre-line">
        {segments.map((s, i) =>
          s.citation === null ? (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: the answer's parts in their order, drawn from its text alone, never moved
              key={`${i}-text`}
            >
              {s.text}
            </span>
          ) : (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: the answer's parts in their order, drawn from its text alone, never moved
              key={`${i}-cited`}
            >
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
                  <SourceLine key={`${s.target_kind}-${s.target_id}`} source={s} />
                ))}
              </span>
            </li>
          ))}
        </ol>
      )}
      {turn.coverage && (
        <p className="text-xs text-pretty text-muted-foreground">{turn.coverage.sentence}</p>
      )}
      {turn.outside_text && (
        <p className="text-xs text-pretty text-muted-foreground">{turn.outside_text}</p>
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
      {scope.kind === "case" && turn.share && <Share turn={turn} scope={scope} />}
    </article>
  );
}

/**
 * A source by its kind and name, opening where every citation of it opens (`CitationLink`); a
 * transcript line says who said it and when. "Source unavailable" only when the reader can no
 * longer read it.
 */
function SourceLine({ source }: { source: CitedSource }) {
  if (source.standing === "unavailable") return <span>{SOURCE_UNAVAILABLE}</span>;
  const name = `${citationKinds[source.target_kind].one}: ${source.label}`;
  const outside = source.outside_author
    ? `, written outside your organization by ${source.outside_author}`
    : "";
  const said = source.moment
    ? `, ${source.moment.speaker ? `${source.moment.speaker} at ` : ""}${offsetWords(source.moment.starts_ms)}`
    : "";
  // Replaced since the answer read it: what replaced it, as ADR 0013 asks, beside the name cited.
  const since =
    source.standing === "superseded" ? `. ${source.newer_label ?? "Changed since"}` : "";
  return (
    <span>
      <CitationLink href={source.href} className="underline underline-offset-4">
        {name}
      </CitationLink>
      {said}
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
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: the work log only grows at its end, and two entries may read alike
              key={`${i}-${entry.operation}`}
            >
              {entry.sentence}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * "Share this answer" (Slack AI's check before sharing): the answer as the reader's own Comment on
 * the case, asked first in a dialog saying who will read it, offered only when everything it cites
 * is the case's; otherwise what stops it. Sent as the comment field sends: drawn in the case's
 * comments at once, and under a round's key and id, so sharing again after a lost answer is the
 * same comment, which the server replays (web-8, f-6).
 */
function Share({ turn, scope }: { turn: Turn; scope: Extract<Scope, { kind: "case" }> }) {
  const [asking, setAsking] = useState(false);
  const shareId = useId();
  const { actor } = useSession();
  const place = { projectId: scope.project_id, subject: { case_id: scope.case_id } };
  const post = useWrite("create-comment", {
    invalidates: [commentList(place.subject).queryKey],
    store: {
      model: "comment",
      edit: (store, input) => store.insert(pendingRow(place, input, actor.id)),
    },
  });
  // Cancel keeps the round: a share after a lost answer is the same comment.
  const round = useRoundKey();
  if (!turn.share?.allowed)
    return <p className="text-xs text-pretty text-muted-foreground">{turn.share?.blocker}</p>;
  if (post.isSuccess)
    return <p className="text-xs text-muted-foreground">Shared as your comment.</p>;
  return (
    <ConfirmDialog
      open={asking}
      onOpen={() => setAsking(true)}
      onCancel={() => {
        post.reset();
        setAsking(false);
      }}
      trigger={
        <Button id={shareId} variant="ghost" size="sm" className="-ms-2 w-fit" touch>
          Share this answer
        </Button>
      }
      // Shared, the button is gone and focus goes to the page's content.
      finalFocus={() => document.getElementById(shareId)}
      title="Share this answer on the case?"
      text="It is added as your comment. Everyone who can read the case will see it, as yours."
      action="Share"
      destructive={false}
      pending={post.isPending}
      error={post.error}
      onConfirm={() =>
        void round
          .send((key, id) => post.mutateAsync({ id, case_id: scope.case_id, body: turn.text }, key))
          .then(
            () => setAsking(false),
            // The refusal shows in the dialog (`post.error`).
            () => undefined,
          )
      }
    />
  );
}
