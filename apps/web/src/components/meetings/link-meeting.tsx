import { Badge } from "@ofrecord/ui/components/badge";
import { Button } from "@ofrecord/ui/components/button";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useId } from "react";
import { ErrorMessage } from "@/components/error-message";
import { TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { keys } from "@/lib/keys";
import {
  type CalendarEventRow,
  calendarConnections,
  calendarEvents,
  meetingWhen,
  useNativeMeetings,
} from "@/lib/meetings";
import { useWrite } from "@/lib/writes";

interface OnCase {
  project_id: string;
  case_id: string;
}

const matchWords: Record<NonNullable<CalendarEventRow["match"]>, string> = {
  linked: "Linked",
  case_number: "This case",
  record_name: "This case's party",
};

/**
 * Link a meeting held in Teams (ADR 0018, sections 2 and 9): paste its join link, or, with the
 * reader's calendar connected, pick one of the next two weeks' meetings, those about this case
 * first, as Granola's Coming up offers the meeting now. A Teams meeting's transcript is fetched
 * from Teams once it ends; any other event joins the case as a meeting OfRecord can capture. A
 * `FormDialog`: Escape keeps the link typed, Cancel discards it, and once linked it closes and the
 * meeting opens. The calendar is read only while it is open.
 */
export function LinkMeetingDialog({
  at,
  caseNumber,
  open,
  onOpenChange,
}: {
  at: OnCase;
  caseNumber: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      subject={at.case_id}
      title="Link meeting"
      description={`A Teams meeting's transcript joins Case ${caseNumber} once the meeting ends.`}
    >
      <LinkForm at={at} open={open} onDone={() => onOpenChange(false)} />
    </FormDialog>
  );
}

function useOpenMeeting(at: OnCase) {
  const navigate = useNavigate();
  const { projectSlug } = useParams({ strict: false });
  return async (meetingId: string) => {
    if (projectSlug)
      await navigate({
        to: "/projects/$projectSlug/cases/$caseId/meetings/$meetingId",
        params: { projectSlug, caseId: at.case_id, meetingId },
      });
  };
}

function LinkForm({ at, open, onDone }: { at: OnCase; open: boolean; onDone: () => void }) {
  const id = useId();
  const openMeeting = useOpenMeeting(at);
  const native = useNativeMeetings();
  const link = useWrite("link-meeting", { invalidates: [keys.context(at.case_id)] });
  const form = useForm({
    defaultValues: { join_url: "" },
    onSubmit: async ({ value }) => {
      const meeting = await link.mutateAsync({ ...at, join_url: value.join_url });
      form.reset();
      onDone();
      await openMeeting(meeting.id);
    },
  });
  const { problems, unshown } = useProblems(link.error, [["join_url", `${id}-url`]]);
  return (
    <DialogForm
      form={form}
      label="Link meeting"
      act="Link"
      pending={link.isPending}
      error={unshown}
    >
      <form.Field name="join_url">
        {(field) => (
          <TextField
            id={`${id}-url`}
            label="Teams meeting link"
            required
            placeholder="https://teams.microsoft.com/l/meetup-join/…"
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value)}
            problem={problems.join_url}
          />
        )}
      </form.Field>
      {native && <FromCalendar at={at} open={open} onDone={onDone} />}
    </DialogForm>
  );
}

/**
 * The reader's own upcoming meetings, once a calendar is connected, else where to connect one,
 * read while the dialog is open.
 */
function FromCalendar({ at, open, onDone }: { at: OnCase; open: boolean; onDone: () => void }) {
  const connections = useQuery({ ...calendarConnections(), enabled: open }).data;
  const connected = connections?.items.some((c) => c.account) ?? false;
  const events = useQuery({ ...calendarEvents(at), enabled: open && connected }).data;
  const openMeeting = useOpenMeeting(at);
  const link = useWrite("link-meeting", { invalidates: [keys.context(at.case_id)] });
  const create = useWrite("create-meeting", { invalidates: [keys.context(at.case_id)] });
  if (!connections?.allowed) return null;
  if (!connected)
    return (
      <p className="text-sm text-muted-foreground">
        <Link to="/settings/calendar" className="underline underline-offset-4">
          Connect your calendar
        </Link>{" "}
        to pick from your upcoming meetings.
      </p>
    );
  const take = async (e: CalendarEventRow) => {
    if (e.meeting_id) {
      onDone();
      return openMeeting(e.meeting_id);
    }
    const meeting = e.teams
      ? await link.mutateAsync({ ...at, join_url: e.join_url ?? "" })
      : await create.mutateAsync({
          ...at,
          title: e.title.slice(0, 200) || "Meeting",
          starts_at: e.starts_at,
          ends_at: e.ends_at,
          send_invitation: false,
        });
    onDone();
    await openMeeting(meeting.id);
  };
  return (
    <section aria-labelledby="calendar-events" className="flex flex-col gap-1 border-t pt-3">
      <h3 id="calendar-events" className="text-xs font-medium text-muted-foreground">
        From your calendar
      </h3>
      {events?.unreachable.length ? (
        <p className="text-sm text-muted-foreground">
          Your calendar could not be read just now. Reconnect it in Settings if this goes on.
        </p>
      ) : null}
      {events && events.items.length === 0 && (
        <p className="text-sm text-muted-foreground">No meetings in the next two weeks.</p>
      )}
      <ul className="flex max-h-64 flex-col overflow-y-auto">
        {events?.items.map((e) => (
          <li
            key={`${e.provider}:${e.id}`}
            className="flex min-h-9 items-center gap-2 text-sm pointer-coarse:min-h-11"
          >
            <span className="min-w-0 truncate">{e.title || "Untitled"}</span>
            {e.match && <Badge variant="secondary">{matchWords[e.match]}</Badge>}
            <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
              {meetingWhen(e.starts_at)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              touch
              disabled={link.isPending || create.isPending}
              onClick={() => void take(e)}
            >
              {e.meeting_id ? "Open" : e.teams ? "Link" : "Add"}
            </Button>
          </li>
        ))}
      </ul>
      {(link.error ?? create.error) && <ErrorMessage error={link.error ?? create.error} />}
    </section>
  );
}
