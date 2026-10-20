import { useNativeMeetings } from "@/lib/meetings";
import { mayRun, useSession } from "@/lib/session";
import { LinkMeetingDialog } from "./link-meeting";
import { ScheduleMeetingDialog } from "./schedule-meeting";

interface OnCase {
  project_id: string;
  case_id: string;
}

export type MeetingAct = "schedule" | "link";

/**
 * What a person may do to a case's meetings (docs/client-architecture.md, Context), as the Context
 * tab's "+" menu offers it: Add meeting (Schedule meeting, with an invitation carrying the notice,
 * where OfRecord's own meetings are on), and Link meeting, which takes a Teams link. None for a
 * reader who may not create one.
 */
export function useMeetingActs(projectId: string): { act: MeetingAct; label: string }[] {
  const session = useSession();
  const native = useNativeMeetings();
  if (!mayRun(session, "create-meeting", projectId)) return [];
  return [
    { act: "schedule", label: native ? "Schedule meeting" : "Add meeting" },
    { act: "link", label: "Link meeting" },
  ];
}

/** The dialog of the meeting act open, or none. */
export function MeetingDialogs({
  at,
  caseNumber,
  open,
  onClose,
}: {
  at: OnCase;
  caseNumber: number;
  open: MeetingAct | null;
  onClose: () => void;
}) {
  const native = useNativeMeetings();
  return (
    <>
      <ScheduleMeetingDialog
        at={at}
        invite={native}
        open={open === "schedule"}
        onOpenChange={(o) => !o && onClose()}
      />
      <LinkMeetingDialog
        at={at}
        caseNumber={caseNumber}
        open={open === "link"}
        onOpenChange={(o) => !o && onClose()}
      />
    </>
  );
}
