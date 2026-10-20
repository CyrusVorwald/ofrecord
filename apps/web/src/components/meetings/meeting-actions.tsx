import { Button } from "@ofrecord/ui/components/button";
import { LinkIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { useNativeMeetings } from "@/lib/meetings";
import { mayRun, useSession } from "@/lib/session";
import { LinkMeetingDialog } from "./link-meeting";
import { ScheduleMeetingDialog } from "./schedule-meeting";

interface OnCase {
  project_id: string;
  case_id: string;
}

/**
 * What a person does to a case's meetings (docs/client-architecture.md, Context): the meetings
 * themselves are rows of the Context tab, the Meetings group. Add meeting (Schedule meeting, with
 * an invitation carrying the notice, where OfRecord's own meetings are on); Link meeting takes a
 * Teams link.
 */
export function MeetingActions({ at, caseNumber }: { at: OnCase; caseNumber: number }) {
  const session = useSession();
  const [open, setOpen] = useState<"schedule" | "link" | null>(null);
  const native = useNativeMeetings();
  if (!mayRun(session, "create-meeting", at.project_id)) return null;
  return (
    <>
      <Button touch variant="ghost" size="sm" onClick={() => setOpen("schedule")}>
        <PlusIcon aria-hidden />
        {native ? "Schedule meeting" : "Add meeting"}
      </Button>
      <Button touch variant="ghost" size="sm" onClick={() => setOpen("link")}>
        <LinkIcon aria-hidden />
        Link meeting
      </Button>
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
    </>
  );
}
