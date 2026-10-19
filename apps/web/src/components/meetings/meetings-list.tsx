import { Button } from "@ofrecord/ui/components/button";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { CalendarClockIcon, LinkIcon, MicIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import {
  type MeetingRow,
  meetingList,
  meetingWhen,
  sourceWords,
  useNativeMeetings,
} from "@/lib/meetings";
import { mayRun, useSession } from "@/lib/session";
import { LinkMeetingDialog } from "./link-meeting";
import { ScheduleMeetingDialog } from "./schedule-meeting";

interface OnCase {
  project_id: string;
  case_id: string;
}

/**
 * A case's meetings (docs/client-architecture.md, Meetings), at the density of its other lists:
 * upcoming first, each its time, title, and where its transcript comes from in words ("Transcript
 * from Microsoft Teams", "Transcribed by OfRecord"). Add meeting (Schedule meeting, with an invitation
 * carrying the notice, where OfRecord's own meetings are on); Link meeting takes a Teams link.
 */
export function MeetingsList({ at, caseNumber }: { at: OnCase; caseNumber: number }) {
  const session = useSession();
  const meetings = useQuery(meetingList(at)).data?.items;
  const { projectSlug } = useParams({ strict: false });
  const [open, setOpen] = useState<"schedule" | "link" | null>(null);
  const mayAdd = mayRun(session, "create-meeting", at.project_id);
  const native = useNativeMeetings();
  const now = new Date().toISOString();
  return (
    <div className="flex flex-col gap-3">
      {meetings && meetings.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No meetings yet. Link a Teams meeting, or add one and upload its transcript, and the
          transcript joins the case.
        </p>
      )}
      {meetings && meetings.length > 0 && (
        <ul className="flex flex-col">
          {meetings.map((m) => (
            <li key={m.id}>
              <MeetingLine
                meeting={m}
                at={at}
                projectSlug={projectSlug}
                upcoming={m.starts_at >= now}
              />
            </li>
          ))}
        </ul>
      )}
      {mayAdd && (
        <div className="flex gap-1">
          <Button touch variant="ghost" size="sm" onClick={() => setOpen("schedule")}>
            <PlusIcon aria-hidden />
            {native ? "Schedule meeting" : "Add meeting"}
          </Button>
          <Button touch variant="ghost" size="sm" onClick={() => setOpen("link")}>
            <LinkIcon aria-hidden />
            Link meeting
          </Button>
        </div>
      )}
      <ScheduleMeetingDialog
        at={at}
        invite={native}
        open={open === "schedule"}
        onOpenChange={(o) => setOpen(o ? "schedule" : null)}
      />
      <LinkMeetingDialog
        at={at}
        caseNumber={caseNumber}
        open={open === "link"}
        onOpenChange={(o) => setOpen(o ? "link" : null)}
      />
    </div>
  );
}

const rowClasses =
  "flex min-h-9 items-center gap-3 rounded-md px-2 text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11";

function MeetingLine({
  meeting,
  at,
  projectSlug,
  upcoming,
}: {
  meeting: MeetingRow;
  at: OnCase;
  projectSlug: string | undefined;
  upcoming: boolean;
}) {
  const live = meeting.capture_state === "capturing" || meeting.capture_state === "starting";
  const Icon = live ? MicIcon : CalendarClockIcon;
  const inner = (
    <>
      <Icon
        aria-hidden
        className={
          live ? "size-4 shrink-0 text-destructive" : "size-4 shrink-0 text-muted-foreground"
        }
      />
      <span className="min-w-0 truncate">{meeting.title}</span>
      <span className="shrink-0 text-muted-foreground tabular-nums">
        {meetingWhen(meeting.starts_at)}
      </span>
      <span className="ml-auto shrink-0 truncate text-muted-foreground max-md:hidden">
        {upcoming && meeting.capture_state === "scheduled" && meeting.source === "ofrecord"
          ? "Upcoming"
          : sourceWords(meeting)}
      </span>
    </>
  );
  if (!projectSlug) return <div className={rowClasses}>{inner}</div>;
  return (
    <Link
      to="/projects/$projectSlug/cases/$caseId/meetings/$meetingId"
      params={{ projectSlug, caseId: at.case_id, meetingId: meeting.id }}
      className={rowClasses}
    >
      {inner}
    </Link>
  );
}
