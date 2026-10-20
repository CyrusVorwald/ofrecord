import type { ReferenceAttrs } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@ofrecord/ui/components/popover";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { TextSearchIcon } from "lucide-react";
import { useState } from "react";
import { textLink } from "@/components/tab-link";
import { apiFetch } from "@/lib/api";
import { sourceKinds, useAssistantAvailable } from "@/lib/assistant";
import {
  type Brief,
  type BriefLine,
  briefOptions,
  briefSections,
  briefStatus,
  useBriefStream,
  writingText,
} from "@/lib/brief";
import { keys } from "@/lib/keys";
import { offsetWords } from "@/lib/meetings";
import { referenceTargetText } from "@/lib/pages";
import { useWrite } from "@/lib/writes";

interface OnCase {
  project_id: string;
  case_id: string;
}

/** Where a cited source opens on the case page, when it has a tab of its own. */
const tabOf = (kind: ReferenceAttrs["target_kind"]) =>
  kind === "context_item"
    ? "context"
    : kind === "evidence" || kind === "document_version"
      ? "evidence"
      : kind === "case_history" || kind === "comment"
        ? "history"
        : null;

/** One source a line rests on, read by its id as the reader reads it now, quoted exactly. */
function CitedSource({
  at,
  source,
  projectSlug,
}: {
  at: OnCase;
  source: ReferenceAttrs;
  projectSlug: string;
}) {
  const read = useQuery(referenceTargetText(at, source.target_kind, source.target_id));
  const tab = tabOf(source.target_kind);
  const label = read.data?.label ?? source.label;
  return (
    <li className="flex flex-col gap-1">
      <p className="flex flex-wrap gap-x-1.5 text-xs text-muted-foreground">
        <span>{sourceKinds[source.target_kind]}</span>
        <span aria-hidden>·</span>
        {tab && !read.isError ? (
          <Link
            to="/projects/$projectSlug/cases/$caseId"
            params={{ projectSlug, caseId: at.case_id }}
            search={{ tab }}
            className={textLink}
          >
            {label}
          </Link>
        ) : (
          <span>{read.isError ? "Source unavailable" : label}</span>
        )}
      </p>
      {read.data?.text ? (
        <blockquote className="line-clamp-6 border-l-2 pl-2 text-sm text-pretty whitespace-pre-line">
          {read.data.text}
        </blockquote>
      ) : null}
      {read.data?.moment && (
        <Moment moment={read.data.moment} at={at} projectSlug={projectSlug} source={source} />
      )}
    </li>
  );
}

/** Who said a quoted line and when, as Granola shows it, opening the meeting at that moment. */
function Moment({
  moment,
  at,
  projectSlug,
  source,
}: {
  moment: { meeting_id: string; starts_ms: number; speaker: string | null };
  at: OnCase;
  projectSlug: string;
  source: ReferenceAttrs;
}) {
  return (
    <p className="flex flex-wrap gap-x-1.5 pl-2.5 text-xs text-muted-foreground">
      {moment.speaker && <span>{moment.speaker}</span>}
      {moment.speaker && <span aria-hidden>·</span>}
      <Link
        to="/projects/$projectSlug/cases/$caseId/meetings/$meetingId"
        params={{ projectSlug, caseId: at.case_id, meetingId: moment.meeting_id }}
        search={{ segment: source.target_id }}
        className={textLink}
      >
        {offsetWords(moment.starts_ms)} in the transcript
      </Link>
    </p>
  );
}

/**
 * "Why is this here", as Granola's view source opens on a line: the sources it rests on, by id,
 * each quoted as it reads now. Quiet at rest; shown on hover and focus, and always on a phone.
 */
function WhyHere({ at, line, projectSlug }: { at: OnCase; line: BriefLine; projectSlug: string }) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            touch
            aria-label="Why is this here"
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 max-md:opacity-100"
          >
            <TextSearchIcon />
          </Button>
        }
      />
      <PopoverContent align="end" className="w-96 max-w-full">
        <PopoverTitle>Why is this here</PopoverTitle>
        <ul className="flex max-h-96 flex-col gap-3 overflow-y-auto">
          {line.refs.map((r) => (
            <CitedSource key={r.id} at={at} source={r} projectSlug={projectSlug} />
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function Sections({ at, brief, projectSlug }: { at: OnCase; brief: Brief; projectSlug: string }) {
  const sections = brief.draft ? briefSections(brief.draft.content) : [];
  return (
    <div className="flex flex-col gap-5">
      {sections.map((s) => (
        <section key={s.heading} aria-label={s.heading} className="flex flex-col gap-1.5">
          <h3 className="text-sm font-medium">{s.heading}</h3>
          {s.lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing recorded.</p>
          ) : (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm marker:text-muted-foreground">
              {s.lines.map((l) => (
                <li key={l.key} className="group">
                  <span className="flex items-start gap-1">
                    <span className="min-w-0 flex-1 text-pretty">{l.text}</span>
                    <WhyHere at={at} line={l} projectSlug={projectSlug} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

const statusWords: Record<string, string> = {
  sent: "Sent",
  discarded: "Discarded",
  superseded: "Set aside",
  stale: "The case changed since",
};

/**
 * The follow-ups it proposed, each a Draft of a real operation, sent or discarded in place, as a
 * Granola draft block is; its words open its Draft's page, where it is reviewed and edited first.
 */
function FollowUps({
  brief,
  busy,
  onSend,
  onDiscard,
}: {
  brief: Brief;
  busy: string | null;
  onSend: (id: string) => void;
  onDiscard: (id: string) => void;
}) {
  if (brief.follow_ups.length === 0) return null;
  return (
    <section aria-label="Follow-ups" className="flex flex-col gap-1.5">
      <h3 className="text-sm font-medium">Follow-ups</h3>
      <ul className="flex flex-col">
        {brief.follow_ups.map((f) => (
          <li
            key={f.id}
            className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5 text-sm last:border-b-0"
          >
            <Link
              to="/drafts/$draftId"
              params={{ draftId: f.id }}
              className="min-w-0 flex-1 text-pretty hover:underline"
            >
              {f.confirmation}
            </Link>
            {f.status === "open" ? (
              <span className="flex gap-1">
                <Button
                  size="sm"
                  variant="outline"
                  touch
                  disabled={busy !== null}
                  onClick={() => onSend(f.id)}
                >
                  {busy === `send:${f.id}` ? "Sending" : "Send"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  touch
                  disabled={busy !== null}
                  onClick={() => onDiscard(f.id)}
                >
                  Discard
                </Button>
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">{statusWords[f.status]}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The brief as the assistant writes it, before the server has kept it: never the record. */
export function Writing({ text, onStop }: { text: string; onStop: () => void }) {
  return (
    <section aria-label="Being written" className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        Being written by the assistant. Nothing is kept until it is done.
      </p>
      <p className="text-sm text-pretty whitespace-pre-line text-muted-foreground">
        {writingText(text)}
      </p>
      <Button size="sm" variant="ghost" touch className="self-start" onClick={onStop}>
        Stop
      </Button>
    </section>
  );
}

/** Saving the brief as a page sends its Draft; the page is the reader's from then. */
function PageActions({
  at,
  brief,
  projectSlug,
  onSave,
  onDiscard,
  busy,
}: {
  at: OnCase;
  brief: Brief;
  projectSlug: string;
  onSave: () => void;
  onDiscard: () => void;
  busy: string | null;
}) {
  const draft = brief.draft;
  if (!draft) return null;
  if (draft.status === "sent" && draft.page_id)
    return (
      <Link
        to="/projects/$projectSlug/cases/$caseId/pages/$pageId"
        params={{ projectSlug, caseId: at.case_id, pageId: draft.page_id }}
        className={`${textLink} text-sm`}
      >
        Saved as a page. Open it
      </Link>
    );
  if (draft.status !== "open") return null;
  return (
    <div className="flex gap-1">
      <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={onSave}>
        {busy === "save" ? "Saving" : "Save as page"}
      </Button>
      <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={onDiscard}>
        Discard
      </Button>
    </div>
  );
}

/**
 * The Brief tab (ADR 0018, section 4; docs/client-architecture.md, The case brief): the reader's own
 * Draft the assistant made from everything on the case, read only from the server. Drafting waits
 * for the server and shows "Drafting" meanwhile; nothing is shown before it answers.
 */
export function CaseBrief({ at, projectSlug }: { at: OnCase; projectSlug: string }) {
  const available = useAssistantAvailable();
  const query = briefOptions(at);
  const brief = useQuery(query).data;
  const invalidates = [query.queryKey, keys.lists("drafts")];
  const stream = useBriefStream(at);
  const discard = useWrite("discard-draft", { invalidates });
  const send = useWrite("send-draft", {
    invalidates: [...invalidates, keys.pages(at.case_id), keys.everyCase()],
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(null);
    }
  };
  /** Sends a Draft as it stands, its input read from the server first. */
  const sendDraft = (id: string, what: string) =>
    act(what, async () => {
      const d = await apiFetch("get-draft", { draft_id: id });
      await send.mutateAsync({ draft_id: d.id, input: d.input, base_version: d.base_version });
    });
  if (available === false)
    return (
      <p className="text-sm text-muted-foreground">
        The assistant is unavailable in this deployment.
      </p>
    );
  if (brief === undefined) return null;
  const drafting = stream.following !== null;
  const current = brief.brief;
  const failed = error ?? stream.error?.message ?? null;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground" role="status">
          {briefStatus(current, drafting)}
        </p>
        <Button
          size="sm"
          variant={current && !current.stale ? "ghost" : "outline"}
          touch
          disabled={busy !== null || drafting}
          onClick={() => void stream.draft()}
        >
          {drafting ? "Drafting" : current ? "Draft again" : "Draft the brief"}
        </Button>
      </div>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {failed}
        </p>
      )}
      {stream.following && <Writing text={stream.following.text} onStop={stream.stop} />}
      {current && !drafting && (
        <>
          <Sections at={at} brief={current} projectSlug={projectSlug} />
          <FollowUps
            brief={current}
            busy={busy}
            onSend={(id) => void sendDraft(id, `send:${id}`)}
            onDiscard={(id) => void act("discard", () => discard.mutateAsync({ draft_id: id }))}
          />
          <footer className="flex flex-col gap-2 border-t pt-3">
            <p className="text-xs text-muted-foreground">
              {current.coverage.sentence}
              {current.read_outside_text
                ? " It read text written outside your organization; what it proposes waits for you."
                : ""}
            </p>
            <PageActions
              at={at}
              brief={current}
              projectSlug={projectSlug}
              busy={busy}
              onSave={() => void sendDraft(current.draft?.id ?? "", "save")}
              onDiscard={() =>
                void act("discard", () =>
                  discard.mutateAsync({ draft_id: current.draft?.id ?? "" }),
                )
              }
            />
          </footer>
        </>
      )}
    </div>
  );
}
