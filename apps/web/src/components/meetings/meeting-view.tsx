import { Badge } from "@ofrecord/ui/components/badge";
import { Button } from "@ofrecord/ui/components/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@ofrecord/ui/components/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@ofrecord/ui/components/tabs";
import { useQuery } from "@tanstack/react-query";
import { CaptionsIcon } from "lucide-react";
import { useState } from "react";
import {
  type Meeting,
  meetingOptions,
  meetingWhen,
  sourceWords,
  summariesOptions,
  useNativeMeetings,
} from "@/lib/meetings";
import { mayRun, useSession } from "@/lib/session";
import { Acknowledge, CaptureBar, ConsentGate, NoticePrompt } from "./capture-bar";
import { DraftMinutes } from "./draft-minutes";
import { NotesEditor } from "./notes-editor";
import { PlatformSummary } from "./platform-summary";
import { TranscriptPanel } from "./transcript-panel";
import { UploadTranscript } from "./upload-transcript";
import { type Capture, useCapture } from "./use-capture";

interface OnMeeting {
  project_id: string;
  meeting_id: string;
}

/**
 * A meeting (docs/client-architecture.md, Meetings), as Granola's note page is laid out and with
 * Linear's restraint: its title, time, source, and who attends at the head; Your notes in the
 * middle, private to the reader; the transcript at the side (a sheet on a phone); and the capture
 * bar at the foot. A platform's own summary sits in a tab of its own, never in Your notes' place.
 */
export function MeetingView({ at, focus }: { at: OnMeeting; focus?: string | undefined }) {
  const meeting = useQuery(meetingOptions(at)).data;
  return meeting ? <Loaded at={at} meeting={meeting} focus={focus} /> : null;
}

/** What the transcript says while it has no line, by where the meeting's transcript comes from. */
function emptyWords(m: Meeting): string {
  if (m.source === "teams") return sourceWords(m);
  if (m.capture_state === "scheduled") return "No transcript yet. Upload the meeting's transcript.";
  return "Listening…";
}

function Loaded({
  at,
  meeting,
  focus,
}: {
  at: OnMeeting;
  meeting: Meeting;
  focus: string | undefined;
}) {
  const session = useSession();
  const me = session.actor.id;
  const capture = useCapture(at, meeting);
  const native = useNativeMeetings();
  const summaries = useQuery(summariesOptions(at)).data?.items ?? [];
  // A citation's moment opens the transcript where it is not beside the notes.
  const [sheet, setSheet] = useState(
    () => focus !== undefined && !window.matchMedia?.("(min-width: 1280px)").matches,
  );
  const mine = meeting.attendees.find((a) => a.actor_id === me && a.kind === "member");
  const mayWrite = mayRun(session, "upload-transcript", at.project_id);
  const capturing = meeting.capture_actor_id === me && capture.streaming;
  const acknowledged = meeting.consent_events.some(
    (e) => e.kind === "acknowledged" && e.attendee_id === mine?.id,
  );
  const live = meeting.capture_state === "capturing" || meeting.capture_state === "starting";
  const transcript = (
    <TranscriptPanel
      at={at}
      me={me}
      live={capture.finals}
      interim={capture.interim}
      empty={emptyWords(meeting)}
      focus={focus}
    />
  );
  return (
    <div className="flex flex-col md:min-h-0 md:flex-1 xl:flex-row xl:overflow-hidden">
      <div className="flex min-w-0 flex-col xl:flex-1 xl:overflow-y-auto">
        <div className="flex max-w-3xl flex-col gap-6 px-4 py-6 md:px-8">
          <MeetingHead meeting={meeting} />
          {meeting.case_ids[0] && (
            <DraftMinutes
              projectId={at.project_id}
              caseId={meeting.case_ids[0]}
              meetingId={meeting.id}
            />
          )}
          {native && capturing && <NoticePrompt meeting={meeting} capture={capture} />}
          {native && live && mine && meeting.capture_actor_id !== me && !acknowledged && (
            <Acknowledge capture={capture} />
          )}
          <Tabs defaultValue="notes" className="gap-4">
            {summaries.length > 0 && (
              <TabsList variant="line" className="-ml-1.5">
                <TabsTrigger value="notes" className="max-md:h-11">
                  Your notes
                </TabsTrigger>
                <TabsTrigger value="summary" className="max-md:h-11">
                  {summaries[0]?.product}
                </TabsTrigger>
              </TabsList>
            )}
            <TabsContent value="notes">
              <NotesEditor at={at} editable={mine !== undefined} />
            </TabsContent>
            {summaries[0] && (
              <TabsContent value="summary">
                <PlatformSummary summary={summaries[0]} />
              </TabsContent>
            )}
          </Tabs>
          <div className="xl:hidden">
            <Button size="sm" variant="ghost" touch onClick={() => setSheet(true)}>
              <CaptionsIcon aria-hidden />
              Transcript
            </Button>
          </div>
          <Foot
            native={native}
            meeting={meeting}
            capture={capture}
            me={me}
            attends={mine !== undefined}
            mayWrite={mayWrite}
            at={at}
          />
        </div>
      </div>
      <aside
        aria-label="Transcript"
        className="hidden xl:flex xl:w-96 xl:flex-col xl:overflow-y-auto xl:border-l xl:px-6 xl:py-6"
      >
        {transcript}
      </aside>
      <Sheet open={sheet} onOpenChange={setSheet}>
        <SheetContent side="bottom" className="max-h-dvh overflow-y-auto px-4 pb-6">
          <SheetHeader className="px-0">
            <SheetTitle className="sr-only">Transcript</SheetTitle>
          </SheetHeader>
          {transcript}
        </SheetContent>
      </Sheet>
      {native && <ConsentGate capture={capture} />}
    </div>
  );
}

/** The meeting's head: when, where its transcript comes from, its title, and who attends. */
function MeetingHead({ meeting }: { meeting: Meeting }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">
        {meetingWhen(meeting.starts_at)} · {sourceWords(meeting)}
      </p>
      <h1 className="text-xl font-semibold tracking-tight text-balance wrap-anywhere">
        {meeting.title}
      </h1>
      <ul aria-label="Attendees" className="flex flex-wrap gap-1.5">
        {meeting.attendees.map((a) => (
          <li key={a.id}>
            <Badge variant="outline" className="font-normal">
              {a.name}
              {a.kind !== "member" && <span className="text-muted-foreground"> · outside</span>}
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The foot: the capture bar, what it heard go wrong, and Upload when there is no transcript yet. */
function Foot({
  native,
  meeting,
  capture,
  me,
  attends,
  mayWrite,
  at,
}: {
  native: boolean;
  meeting: Meeting;
  capture: Capture;
  me: string;
  attends: boolean;
  mayWrite: boolean;
  at: OnMeeting;
}) {
  const failed = capture.phase.kind === "failed" ? capture.phase.message : null;
  const uploadable =
    attends && mayWrite && meeting.source === "ofrecord" && meeting.capture_state === "scheduled";
  return (
    <div className="sticky bottom-4 flex flex-col gap-2">
      {native && <CaptureBar meeting={meeting} capture={capture} me={me} attends={attends} />}
      {capture.degraded && <p className="text-sm text-destructive">{capture.degraded}</p>}
      {capture.note && <p className="text-sm text-muted-foreground">{capture.note}</p>}
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {failed}
        </p>
      )}
      {uploadable && capture.phase.kind === "idle" && <UploadTranscript at={at} />}
    </div>
  );
}
