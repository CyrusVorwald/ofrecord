import type { ReferenceAttrs } from "@ofrecord/schemas";
import { SOURCE_UNAVAILABLE } from "@ofrecord/schemas/page-text";
import { Button } from "@ofrecord/ui/components/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { TextSearchIcon } from "lucide-react";
import { useState } from "react";
import { AnchoredLayer } from "@/components/anchored-form";
import { CitationLink } from "@/components/citation-link";
import { CommandButton, type SentWrite } from "@/components/command-button";
import { ErrorMessage, Pending } from "@/components/error-message";
import { textLink } from "@/components/tab-link";
import { draftOptions, useDiscardDraft, useDiscarding } from "@/lib/act-drafts";
import { useAssistantAvailable } from "@/lib/assistant";
import {
  type Brief,
  type BriefLine,
  briefOptions,
  briefSections,
  briefStatus,
  useBriefStream,
  useFollowAsked,
  writingText,
} from "@/lib/brief";
import { citationKinds, sourceUnavailable } from "@/lib/citations";
import { focusShown } from "@/lib/focus";
import { type Key, keys } from "@/lib/keys";
import { offsetWords } from "@/lib/meetings";
import { referenceTargetText } from "@/lib/pages";
import { say } from "@/lib/toasts";
import { refusedSentence, useShown, useWrite } from "@/lib/writes";

interface OnCase {
  project_id: string;
  case_id: string;
}

/** The brief's own Discard, and Draft again, which focus goes to and comes back from. */
const BRIEF_DISCARD = "brief-discard";
const DRAFT_AGAIN = "brief-draft-again";

/** One source a line rests on, read by its id as the reader reads it now, quoted exactly. */
function CitedSource({ at, source }: { at: OnCase; source: ReferenceAttrs }) {
  const read = useQuery(referenceTargetText(at, source.target_kind, source.target_id));
  const label = read.data?.label ?? source.label;
  return (
    <li className="flex flex-col gap-1">
      <p className="flex flex-wrap gap-x-1.5 text-xs text-muted-foreground">
        <span>{citationKinds[source.target_kind].one}</span>
        <span aria-hidden>·</span>
        {read.isError && sourceUnavailable(read.error) ? (
          <span>{SOURCE_UNAVAILABLE}</span>
        ) : (
          <CitationLink href={read.data?.href ?? null} className={textLink}>
            {label}
          </CitationLink>
        )}
      </p>
      {read.isError && !sourceUnavailable(read.error) && <ErrorMessage error={read.error} />}
      {read.data?.text ? (
        <blockquote className="line-clamp-6 border-l-2 pl-2 text-sm text-pretty whitespace-pre-line">
          {read.data.text}
        </blockquote>
      ) : null}
      {read.data?.moment && <Moment moment={read.data.moment} href={read.data.href} />}
    </li>
  );
}

/** Who said a quoted line and when, as Granola shows it, opening the meeting at that moment. */
function Moment({
  moment,
  href,
}: {
  moment: { starts_ms: number; speaker: string | null };
  href: string | null;
}) {
  return (
    <p className="flex flex-wrap gap-x-1.5 pl-2.5 text-xs text-muted-foreground">
      {moment.speaker && <span>{moment.speaker}</span>}
      {moment.speaker && <span aria-hidden>·</span>}
      <CitationLink href={href} className={textLink}>
        {offsetWords(moment.starts_ms)} in the transcript
      </CitationLink>
    </p>
  );
}

/**
 * "Why is this here", as Granola's view source opens on a line: the sources it rests on, by id,
 * each quoted as it reads now. Quiet at rest; shown on hover and focus, and always on a phone.
 */
function WhyHere({ at, line }: { at: OnCase; line: BriefLine }) {
  const [open, setOpen] = useState(false);
  return (
    <AnchoredLayer
      open={open}
      onOpenChange={setOpen}
      trigger={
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
      title="Why is this here"
      align="end"
      wide
      className="max-w-full"
    >
      <ul className="flex max-h-96 flex-col gap-3 overflow-y-auto">
        {line.refs.map((r) => (
          <CitedSource key={r.id} at={at} source={r} />
        ))}
      </ul>
    </AnchoredLayer>
  );
}

function Sections({ at, brief }: { at: OnCase; brief: Brief }) {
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
                    <WhyHere at={at} line={l} />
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
 * The follow-ups it proposed, each a Draft of a real operation, as its confirmation with Review,
 * which opens its Draft's page, where what it sends and to whom is shown, edited, and sent, and
 * Discard, done at once with Undo (docs/client/case-page.md, The case brief). Nothing is sent from
 * here.
 */
function FollowUps({ brief, invalidates }: { brief: Brief; invalidates: Key[] }) {
  if (brief.follow_ups.length === 0) return null;
  return (
    <section aria-label="Follow-ups" className="flex flex-col gap-1.5">
      <h3 className="text-sm font-medium">Follow-ups</h3>
      <ul className="flex flex-col">
        {brief.follow_ups.map((f) => (
          <FollowUpRow key={f.id} followUp={f} invalidates={invalidates} />
        ))}
      </ul>
    </section>
  );
}

/**
 * One follow-up, whose Discard is done at once with Undo, as a Draft's own (`useDiscardDraft`): the
 * row reads Discarded, focus on that word, and Undo puts the Discard back with focus on it; a
 * refusal shows under that Discard alone.
 */
function FollowUpRow({
  followUp: f,
  invalidates,
}: {
  followUp: Brief["follow_ups"][number];
  invalidates: Key[];
}) {
  const discard = useDiscardDraft(f.id, { invalidates, title: "Discarded the follow-up" });
  const status = useDiscarding(f.id) === undefined ? f.status : "discarded";
  const button = `discard-${f.id}`;
  const said = `status-${f.id}`;
  return (
    <li className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 border-b py-1.5 text-sm last:border-b-0">
      <span className="min-w-0 flex-1 text-pretty">{f.confirmation}</span>
      {status === "open" ? (
        <span className="flex items-baseline gap-3">
          <Link to="/drafts/$draftId" params={{ draftId: f.id }} className={textLink}>
            Review
          </Link>
          <DiscardButton
            id={button}
            error={discard.error}
            onClick={() => {
              // Undo or a refusal draws Discard again, which takes focus back.
              discard.hold(
                () => refocus(button),
                () => refocus(button),
              );
              refocus(said);
            }}
          />
        </span>
      ) : (
        <span id={said} tabIndex={-1} className="text-xs text-muted-foreground outline-none">
          {statusWords[status]}
        </span>
      )}
    </li>
  );
}

/** The brief as shown: its Draft discarded at once while its discard is sent. */
const shownBrief = (brief: Brief | null, discarding: boolean): Brief | null =>
  brief?.draft && discarding
    ? { ...brief, draft: { ...brief.draft, status: "discarded" as const } }
    : brief;

/** Focus on the element `id` once it is drawn, as after a Discard or its Undo. */
const refocus = (id: string) =>
  requestAnimationFrame(() => focusShown(document.getElementById(id)));

/** A Discard done at once, its refusal under it. */
function DiscardButton({
  id,
  error,
  disabled = false,
  onClick,
}: {
  id: string;
  error: Error | undefined;
  disabled?: boolean;
  onClick: () => void;
}) {
  const problem = `${id}-problem`;
  return (
    <span className="flex flex-col items-start gap-1">
      <Button
        id={id}
        size="sm"
        variant="ghost"
        touch
        disabled={disabled}
        aria-describedby={error ? problem : undefined}
        onClick={onClick}
      >
        Discard
      </Button>
      {error && (
        <span id={problem}>
          <ErrorMessage error={error} />
        </span>
      )}
    </span>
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

/**
 * Saving the brief as a page sends its Draft; the page is the reader's from then. Save as page says
 * "Sending" while out and its refusal under it; Discard is done at once with Undo, its refusal
 * under it. Each waits while the other is out.
 */
function PageActions({
  at,
  brief,
  projectSlug,
  save,
  discard,
}: {
  at: OnCase;
  brief: Brief;
  projectSlug: string;
  save: SentWrite & { mutate: () => void };
  discard: ReturnType<typeof useDiscardDraft>;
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
  const sending = save.isPending || discard.pending;
  return (
    <div className="flex items-start gap-1">
      <CommandButton
        write={save}
        size="sm"
        variant="outline"
        touch
        disabled={sending}
        onClick={() => {
          discard.reset?.();
          save.mutate();
        }}
      >
        Save as page
      </CommandButton>
      <DiscardButton
        id={BRIEF_DISCARD}
        error={discard.error}
        disabled={sending}
        onClick={() => {
          save.reset?.();
          discard.reset();
          // Undo or a refusal gives focus back to Discard, shown again; meanwhile the head's Draft
          // again has it.
          discard.hold(
            () => refocus(BRIEF_DISCARD),
            () => refocus(BRIEF_DISCARD),
          );
          refocus(DRAFT_AGAIN);
        }}
      />
    </div>
  );
}

/**
 * The Brief tab (ADR 0018, section 4; docs/client/case-page.md, The case brief): the reader's own
 * Draft the assistant made from everything on the case, read only from the server. Drafting waits
 * for the server and shows "Drafting" meanwhile; nothing is shown before it answers. A brief the
 * reader asked for in another tab is followed here as it is written, as the conversation follows
 * an answer worked elsewhere.
 */
export function CaseBrief({ at, projectSlug }: { at: OnCase; projectSlug: string }) {
  const available = useAssistantAvailable();
  const query = briefOptions(at);
  const read = useQuery(query);
  const brief = read.data;
  const invalidates = [query.queryKey, keys.lists("drafts")];
  const stream = useBriefStream(at);
  useFollowAsked(stream, brief?.drafting);
  const queryClient = useQueryClient();
  const draftId = brief?.brief?.draft?.id;
  const discard = useDiscardDraft(draftId ?? "", {
    invalidates: [query.queryKey],
    title: "Discarded the brief",
  });
  // Discarded at once while its discard is sent, as a Draft's page shows it.
  const discarding = useDiscarding(draftId ?? "") !== undefined;
  const send = useWrite("send-draft", {
    invalidates: [...invalidates, keys.pages(at.case_id), keys.everyCase()],
  });
  // Save as page sends the Draft as it stands, read from the server first, so "Sending" and a
  // failure of either cover both. A read that fails once the tab has gone is said in a toast, as
  // `useWrite` says the send's.
  const shown = useShown();
  const save = useMutation({
    mutationFn: async () => {
      const d = await queryClient
        .fetchQuery({ ...draftOptions(draftId ?? ""), staleTime: 0 })
        .catch((error: unknown) => {
          if (!shown.current) say(refusedSentence(error));
          throw error;
        });
      return send.mutateAsync({ draft_id: d.id, input: d.input, base_version: d.base_version });
    },
  });
  if (available === false)
    return (
      <p className="text-sm text-muted-foreground">
        The assistant is unavailable in this deployment.
      </p>
    );
  // Never a blank tab: a placeholder while it is read, and why where it cannot be (clarity critique).
  if (brief === undefined) return <Pending error={read.error} what="brief" lines={2} />;
  const drafting = stream.following !== null;
  const current = shownBrief(brief.brief, discarding);
  const status = briefStatus(current, {
    here: stream.here,
    drafting: stream.elsewhere ?? stream.drafting(brief.drafting),
    stopped: stream.stopped,
  });
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 text-sm text-muted-foreground" role="status">
          {status}
        </p>
        <Button
          id={DRAFT_AGAIN}
          size="sm"
          variant={current && !current.stale ? "ghost" : "outline"}
          touch
          // A new brief waits for the page's own Save as page and Discard; a follow-up's Discard
          // does not touch the brief. Focusable while it waits, as Discard gives it focus.
          disabled={save.isPending || discard.pending || drafting}
          focusableWhenDisabled
          onClick={() => void stream.draft()}
        >
          {drafting ? "Drafting" : current ? "Draft again" : "Draft the brief"}
        </Button>
      </div>
      {stream.error && <ErrorMessage error={stream.error} />}
      {stream.following && <Writing text={stream.following.text} onStop={stream.stop} />}
      {current && !drafting && (
        <>
          <Sections at={at} brief={current} />
          <FollowUps brief={current} invalidates={[query.queryKey]} />
          <footer className="flex flex-col gap-2 border-t pt-3">
            <p className="text-xs text-muted-foreground">
              {current.coverage.sentence}
              {current.outside_text ? ` ${current.outside_text}` : ""}
            </p>
            <PageActions
              at={at}
              brief={current}
              projectSlug={projectSlug}
              save={save}
              discard={discard}
            />
          </footer>
        </>
      )}
    </div>
  );
}
