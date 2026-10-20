import { Button } from "@ofrecord/ui/components/button";
import { Input } from "@ofrecord/ui/components/input";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { EraserIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import type { Channel } from "@/lib/capture/frames";
import { keys } from "@/lib/keys";
import { offsetWords, type Segment, speakerWords, transcriptOptions } from "@/lib/meetings";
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
 * speaker, how the speaker is known ("from Microsoft Teams", "not confirmed"), and its moment;
 * the line being heard now at the foot, never stored; Find in transcript at the head.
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
  const needle = find.trim().toLowerCase();
  const shown = needle ? lines.filter((l) => l.text.toLowerCase().includes(needle)) : lines;
  const hearing = (Object.entries(interim) as [string, string | undefined][]).filter(([, t]) => t);
  useEffect(() => {
    if (focus && stored.some((s) => s.id === focus))
      document.getElementById(`segment-${focus}`)?.scrollIntoView?.({ block: "center" });
    else if (!needle) end.current?.scrollIntoView?.({ block: "nearest" });
  }, [lines.length, hearing.length, needle, focus]);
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
            onChange={(e) => setFind(e.target.value)}
            className="pl-8"
            data-touch
          />
        </div>
      )}
      {lines.length === 0 && hearing.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ol className="flex flex-col gap-2" aria-live="off">
          {shown.map((l) => (
            <TranscriptLine
              key={l.key}
              line={l}
              focused={l.key === focus}
              remove={mayRemove && !l.gap && !l.live ? at : null}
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
    </div>
  );
}

/**
 * One line: its speaker, how the speaker is known, its moment, and its words. Where the reader may,
 * one quiet control at the line's end, shown on hover or focus, removes its words, asked once in
 * place since it cannot be undone (wave 6 fix phase, F6).
 */
function TranscriptLine({
  line,
  focused,
  remove,
}: {
  line: Line;
  focused: boolean;
  remove: OnMeeting | null;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <li
      id={`segment-${line.key}`}
      aria-current={focused ? "true" : undefined}
      className={cn(
        "group flex scroll-mt-4 flex-col gap-0.5 rounded-md",
        line.mine && "items-end",
        focused && "ring-2 ring-ring",
      )}
    >
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {line.speaker && <span className="font-medium text-foreground">{line.speaker}</span>}
        {line.source && <span>{line.source}</span>}
        <span className="tabular-nums">{offsetWords(line.at)}</span>
        {remove && !asking && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Remove these words"
            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
            onClick={() => setAsking(true)}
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
          line.live && "opacity-80",
        )}
      >
        {line.text}
      </p>
      {remove && asking && (
        <RemoveWords at={remove} segmentId={line.key} onDone={() => setAsking(false)} />
      )}
    </li>
  );
}

/** Asks once before removing a line's words; a legal hold's refusal is said here. */
function RemoveWords({
  at,
  segmentId,
  onDone,
}: {
  at: OnMeeting;
  segmentId: string;
  onDone: () => void;
}) {
  const redact = useWrite("redact-transcript-segment", {
    invalidates: [keys.transcript(at.meeting_id), keys.meeting(at.meeting_id)],
  });
  return (
    <div className="flex max-w-5/6 flex-col gap-1.5 text-sm">
      <p>Remove these words for everyone? This cannot be undone.</p>
      {redact.error && <ErrorMessage error={redact.error} />}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="destructive"
          aria-busy={redact.isPending || undefined}
          disabled={redact.isPending}
          onClick={() =>
            redact.mutate({ ...at, segment_id: segmentId }, { onSuccess: () => onDone() })
          }
        >
          {redact.isPending ? "Removing" : "Remove"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Keep
        </Button>
      </div>
    </div>
  );
}
