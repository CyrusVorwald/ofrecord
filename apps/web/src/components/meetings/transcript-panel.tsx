import { Button } from "@ofrecord/ui/components/button";
import { Input } from "@ofrecord/ui/components/input";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, ChevronUpIcon, EraserIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type { Channel } from "@/lib/capture/frames";
import { keys } from "@/lib/keys";
import { offsetWords, type Segment, speakerWords, transcriptOptions } from "@/lib/meetings";
import { continuesRun, matchesOf, stepMatch } from "@/lib/transcript";
import { useWrite } from "@/lib/writes";
import type { LiveFinal } from "./use-capture";

interface OnMeeting {
  project_id: string;
  meeting_id: string;
}

/** One line of the transcript as the drawer shows it, stored or still live. */
interface Line {
  key: string;
  mine: boolean;
  speaker: string | null;
  source: string | null;
  at: number;
  text: string;
  gap?: boolean;
  live?: boolean;
  /** A stored line whose words someone removed. */
  removed?: boolean;
}

const fromSegment = (s: Segment, me: string): Line => ({
  key: s.id,
  mine: s.channel === 0 || (s.channel === null && s.speaker_actor_id === me),
  speaker: s.excluded ? null : (s.speaker_label ?? (s.channel === 1 ? "Others" : null)),
  source: s.excluded ? null : speakerWords(s),
  at: s.starts_ms,
  text: s.excluded ? "Left out of the transcript" : s.redacted ? "Words removed" : s.text,
  gap: s.excluded || s.redacted,
  removed: s.redacted,
});

/**
 * The transcript beside the notes (docs/client-architecture.md, Meetings), as Granola's drawer
 * lays it: the reader's own channel on the right, everyone else on the left, each line with its
 * speaker, how the speaker is known ("from Microsoft Teams", "not confirmed"), and its moment, a
 * speaker's consecutive lines under one name; the line being heard now at the foot, never stored;
 * Find in transcript at the head, which marks every match in place and steps through them with
 * Enter and Shift with Enter, "2 of 5", as a browser's find does.
 */
export function TranscriptPanel({
  at,
  me,
  live,
  interim,
  empty,
  focus,
  mayRemove = false,
}: {
  at: OnMeeting;
  /** The reader attended or captured it, so may remove a line's words (`redact-transcript-segment`). */
  mayRemove?: boolean;
  /** The segment a citation opened the meeting at: scrolled to and marked. */
  focus?: string | undefined;
  me: string;
  live: LiveFinal[];
  interim: Partial<Record<Channel, string>>;
  /** What the drawer says while it has no line. */
  empty: string;
}) {
  const stored = useQuery(transcriptOptions(at)).data?.items ?? [];
  const [find, setFind] = useState("");
  // The line whose words the reader asked to remove, asked about in the panel's one dialog.
  const [removing, setRemoving] = useState<string | null>(null);
  const end = useRef<HTMLLIElement>(null);
  const lines: Line[] = [
    ...stored.map((s) => fromSegment(s, me)),
    ...live
      .filter((f) => !stored.some((s) => s.channel === f.channel && s.starts_ms === f.starts_ms))
      .map((f, i) => ({
        key: `live-${i}`,
        mine: f.channel === 0,
        speaker: f.channel === 0 ? "You" : "Others",
        source: null,
        at: f.starts_ms,
        text: f.text,
        live: true,
      })),
  ];
  const needle = find.trim();
  const matches = matchesOf(lines, find);
  const [current, setCurrent] = useState(0);
  const shownMatch = matches.length ? Math.min(current, matches.length - 1) : -1;
  const currentKey = shownMatch >= 0 ? lines[matches[shownMatch] as number]?.key : undefined;
  const runs = continuesRun(lines);
  const hearing = (Object.entries(interim) as [string, string | undefined][]).filter(([, t]) => t);
  const step = (by: 1 | -1) => setCurrent(stepMatch(matches.length, shownMatch, by));
  // The cited segment, once it is among the stored lines.
  const cited = focus !== undefined && stored.some((s) => s.id === focus) ? focus : undefined;
  // As a line arrives or a match is chosen: the match, else the cited line, else the foot.
  useEffect(() => {
    if (lines.length + hearing.length === 0) return;
    if (currentKey)
      document.getElementById(`segment-${currentKey}`)?.scrollIntoView?.({ block: "center" });
    else if (cited)
      document.getElementById(`segment-${cited}`)?.scrollIntoView?.({ block: "center" });
    else if (!needle) end.current?.scrollIntoView?.({ block: "nearest" });
  }, [lines.length, hearing.length, needle, cited, currentKey]);
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">Transcript</h2>
        {lines.length > 0 && (
          <span className="text-xs text-muted-foreground tabular-nums">{lines.length}</span>
        )}
      </div>
      {lines.length > 0 && (
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Find in transcript"
            placeholder="Find in transcript"
            value={find}
            onChange={(e) => {
              setFind(e.target.value);
              setCurrent(0);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || matches.length === 0) return;
              e.preventDefault();
              step(e.shiftKey ? -1 : 1);
            }}
            className={needle ? "pr-32 pl-8" : "pl-8"}
            data-touch
          />
          {needle && (
            <span className="absolute inset-y-0 right-1 flex items-center gap-0.5 text-xs text-muted-foreground">
              <span role="status" className="px-1 tabular-nums">
                {matches.length ? `${shownMatch + 1} of ${matches.length}` : "No match"}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Previous match"
                disabled={matches.length === 0}
                onClick={() => step(-1)}
              >
                <ChevronUpIcon aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label="Next match"
                disabled={matches.length === 0}
                onClick={() => step(1)}
              >
                <ChevronDownIcon aria-hidden />
              </Button>
            </span>
          )}
        </div>
      )}
      {lines.length === 0 && hearing.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ol className="flex flex-col gap-2" aria-live="off">
          {lines.map((l, i) => (
            <TranscriptLine
              key={l.key}
              line={l}
              focused={l.key === focus || l.key === currentKey}
              continues={runs[i] ?? false}
              found={matches.includes(i)}
              onRemove={mayRemove && !l.gap && !l.live ? setRemoving : undefined}
            />
          ))}
          {!needle &&
            hearing.map(([channel, text]) => (
              <li
                key={`hearing-${channel}`}
                className={cn(
                  "text-sm text-muted-foreground italic",
                  channel === "0" && "text-right",
                )}
              >
                {text}
              </li>
            ))}
          <li ref={end} aria-hidden className="h-0" />
        </ol>
      )}
      {mayRemove && <RemoveWords at={at} segmentId={removing} onClose={() => setRemoving(null)} />}
    </div>
  );
}

/**
 * One line: its speaker, how they are known, and its moment over the first of a speaker's run,
 * the moment alone, on hover and focus, over each line after it; a match of Find is marked. Where
 * the reader may, one quiet control at the line's end, shown on hover or focus, removes its words,
 * asked first in a dialog over the transcript since it cannot be undone (FB-4), so no line moves.
 */
function TranscriptLine({
  line,
  focused,
  continues,
  found,
  onRemove,
}: {
  line: Line;
  focused: boolean;
  continues: boolean;
  found: boolean;
  /** Asks to remove the line's words, where the reader may. */
  onRemove?: ((segmentId: string) => void) | undefined;
}) {
  return (
    <li
      id={`segment-${line.key}`}
      aria-current={focused ? "true" : undefined}
      className={cn(
        "group/line flex scroll-mt-4 flex-col gap-0.5 rounded-md",
        line.mine && "items-end",
        continues && "-mt-1",
        focused && "ring-2 ring-ring",
      )}
    >
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {continues ? (
          <span className="sr-only">{offsetWords(line.at)}</span>
        ) : (
          <>
            {line.speaker && <span className="font-medium text-foreground">{line.speaker}</span>}
            {line.source && <span>{line.source}</span>}
            <span className="tabular-nums">{offsetWords(line.at)}</span>
          </>
        )}
        {onRemove && (
          <Button
            id={eraserId(line.key)}
            variant="ghost"
            size="icon-xs"
            aria-label="Remove these words"
            aria-haspopup="dialog"
            className="opacity-0 group-hover/line:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
            onClick={() => onRemove(line.key)}
          >
            <EraserIcon aria-hidden />
          </Button>
        )}
      </span>
      <p
        className={cn(
          "max-w-5/6 rounded-md px-2.5 py-1.5 text-sm wrap-anywhere",
          line.mine ? "bg-secondary" : "bg-muted",
          line.gap && "text-muted-foreground italic",
          found && "ring-1 ring-ring/50",
          line.live && "opacity-80",
        )}
      >
        {line.text}
      </p>
    </li>
  );
}

/**
 * The one question the transcript asks before removing a line's words for everyone (review nit:
 * one dialog for the panel, not one per line); a legal hold's refusal is said in it. Focus returns
 * to the eraser that asked.
 */
function RemoveWords({
  at,
  segmentId,
  onClose,
}: {
  at: OnMeeting;
  segmentId: string | null;
  onClose: () => void;
}) {
  const redact = useWrite("redact-transcript-segment", {
    invalidates: [keys.transcript(at.meeting_id), keys.meeting(at.meeting_id)],
  });
  // The line asked about stays named while the question closes.
  const asked = useRef(segmentId);
  if (segmentId) asked.current = segmentId;
  return (
    <ConfirmDialog
      open={segmentId !== null}
      title="Remove these words?"
      text="They are removed for everyone, and this cannot be undone. The transcript keeps a line saying words were removed."
      action="Remove"
      pending={redact.isPending}
      error={redact.error}
      finalFocus={() => document.getElementById(eraserId(asked.current ?? ""))}
      onConfirm={() =>
        redact.mutate({ ...at, segment_id: asked.current ?? "" }, { onSuccess: onClose })
      }
      onCancel={() => {
        redact.reset();
        onClose();
      }}
    />
  );
}

/** A line's eraser, by its segment, which the question gives focus back to. */
const eraserId = (segmentId: string) => `erase-${segmentId}`;
