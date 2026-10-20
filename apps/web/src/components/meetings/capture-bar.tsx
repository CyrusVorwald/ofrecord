import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import { cn } from "@ofrecord/ui/lib/utils";
import { CircleIcon, PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useId } from "react";
import { ActorName } from "@/components/actor-name";
import { Check } from "@/components/fields";
import type { Meeting } from "@/lib/meetings";
import type { Capture } from "./use-capture";

/**
 * The capture bar (ADR 0018, section 6, layer 7; docs/client-architecture.md, Meetings), at the
 * foot of the meeting as Granola's pill is: an indicator that cannot be hidden while capture runs,
 * its state in words ("Starting" until the server has the gate and the notice), Pause, Resume, and
 * Stop, each one press. Any attending member may pause or stop; only the person capturing resumes.
 */
export function CaptureBar({
  meeting,
  capture,
  me,
  attends,
}: {
  meeting: Meeting;
  capture: Capture;
  me: string;
  attends: boolean;
}) {
  const state = meeting.capture_state;
  const mine = meeting.capture_actor_id === me;
  if (meeting.source !== "ofrecord") return null;
  if (state === "ended") return null;
  if (state === "scheduled")
    return <StartBar meeting={meeting} capture={capture} attends={attends} />;
  const running = state === "capturing" || state === "starting";
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm shadow-xs"
    >
      <CircleIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0",
          running
            ? "animate-pulse fill-destructive text-destructive"
            : "fill-muted-foreground text-muted-foreground",
        )}
      />
      <span className="font-medium">{stateWords[state]}</span>
      {!mine && meeting.capture_actor_id && (
        <span className="text-muted-foreground">
          by <ActorName id={meeting.capture_actor_id} />
        </span>
      )}
      {mine && !capture.streaming && running && (
        <span className="text-muted-foreground">in another tab or window</span>
      )}
      <span className="ml-auto flex gap-1">
        {mine && !capture.streaming && (
          <Button size="sm" variant="ghost" touch onClick={() => capture.start()}>
            Reconnect
          </Button>
        )}
        {state === "paused" && mine && (
          <Button size="sm" variant="ghost" touch onClick={() => capture.resume()}>
            <PlayIcon aria-hidden />
            Resume
          </Button>
        )}
        {running && attends && (
          <Button size="sm" variant="ghost" touch onClick={capture.pause}>
            <PauseIcon aria-hidden />
            Pause
          </Button>
        )}
        {attends && (
          <Button size="sm" variant="ghost" touch onClick={capture.stop}>
            <SquareIcon aria-hidden />
            Stop
          </Button>
        )}
      </span>
    </div>
  );
}

const stateWords: Record<Meeting["capture_state"], string> = {
  scheduled: "Not capturing",
  starting: "Starting",
  capturing: "Capturing",
  paused: "Paused",
  ended: "Ended",
};

/** Before capture: Capture, and in a Chromium browser on a computer, whether to take a tab's audio. */
function StartBar({
  meeting,
  capture,
  attends,
}: {
  meeting: Meeting;
  capture: Capture;
  attends: boolean;
}) {
  const id = useId();
  if (meeting.capture_unavailable)
    return <p className="text-sm text-muted-foreground">{meeting.capture_unavailable}</p>;
  if (!attends)
    return (
      <p className="text-sm text-muted-foreground">
        Only a member who attends this meeting can capture it.
      </p>
    );
  const opening = capture.phase.kind === "opening";
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button touch onClick={() => capture.start()} disabled={opening}>
          <CircleIcon aria-hidden className="fill-current" />
          {opening ? "Starting…" : "Capture"}
        </Button>
        {capture.support.tabAudio && (
          <Check
            id={`${id}-tab`}
            label="Also capture a meeting tab's audio"
            checked={capture.withTab}
            onChange={capture.setWithTab}
          />
        )}
      </div>
      {capture.support.limit && (
        <p className="text-xs text-muted-foreground">{capture.support.limit}</p>
      )}
    </div>
  );
}

/**
 * The spoken notice (ADR 0018, section 6, layer 3): what the person capturing reads aloud first, so
 * it lands in the transcript and reaches people in the room or dialled in; the capture turns from
 * starting to capturing once they say they have. A late joiner brings Repeat the notice.
 */
export function NoticePrompt({ meeting, capture }: { meeting: Meeting; capture: Capture }) {
  if (meeting.capture_state === "starting")
    return (
      <div className="flex flex-col gap-2 rounded-lg border px-3 py-3 text-sm">
        <p className="font-medium">Read this aloud to everyone first</p>
        <blockquote className="border-l-2 pl-3 text-muted-foreground">
          {meeting.settings.notice_text}
        </blockquote>
        <Button size="sm" touch className="self-start" onClick={capture.noticeSpoken}>
          I read it aloud
        </Button>
      </div>
    );
  return (
    <Button size="sm" variant="ghost" touch className="self-start" onClick={capture.noticeRepeated}>
      Repeat the notice for someone who joined
    </Button>
  );
}

/** One press for a member who attends and is not capturing (layer 5). */
export function Acknowledge({ capture }: { capture: Capture }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
      <span>This meeting is being captured for the case record.</span>
      <Button size="sm" variant="ghost" touch className="ml-auto" onClick={capture.acknowledge}>
        Acknowledge
      </Button>
    </div>
  );
}

/**
 * The consent gate (ADR 0018, section 6, layer 2), worded as Granola's workspace policy dialog is:
 * a confirm says what the rules found and asks the person to confirm everyone was told; an override
 * says the organization's rules say not to, and to continue only if everyone agreed. The answer is
 * recorded with the rules that asked before any audio flows.
 */
export function ConsentGate({
  capture,
}: {
  capture: Pick<Capture, "phase" | "start" | "resume" | "cancelAsk">;
}) {
  const phase = capture.phase;
  const asking = phase.kind === "asking";
  const override = asking && phase.ask.action === "override";
  const answer = () => {
    if (!asking) return;
    if (phase.mode === "start") capture.start(true);
    else capture.resume(true);
  };
  return (
    <Dialog open={asking} onOpenChange={(open) => !open && capture.cancelAsk()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {override
              ? "Your organization's rules say not to capture this meeting"
              : "Confirm before capturing"}
          </DialogTitle>
          <DialogDescription>
            {override
              ? "Only continue if everyone in the meeting has agreed to be transcribed."
              : "By capturing you confirm everyone in the meeting has been told it is transcribed for the case record."}
          </DialogDescription>
        </DialogHeader>
        {asking && (
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
            {phase.ask.findings.map((finding) => (
              <li key={finding}>{finding}</li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="ghost" touch onClick={capture.cancelAsk}>
            Don't capture
          </Button>
          <Button variant={override ? "destructive" : "default"} touch onClick={answer}>
            {override ? "Override and capture" : "Capture"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
