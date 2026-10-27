import { Button } from "@ofrecord/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ofrecord/ui/components/dialog";
import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useId } from "react";
import { ErrorMessage } from "@/components/error-message";
import {
  Check,
  problemAt,
  Select,
  selectOptions,
  TextareaField,
  TextField,
} from "@/components/fields";
import { instantOfInput } from "@/lib/format";
import { keys } from "@/lib/keys";
import { durations, emailsIn, localInput, startsOf } from "@/lib/meeting-times";
import { useSession } from "@/lib/session";
import { memberList, organizationSettingsOptions } from "@/lib/tables";
import { useWrite } from "@/lib/writes";

interface OnCase {
  project_id: string;
  case_id: string;
}

/**
 * Schedule a meeting about the case (ADR 0018, section 6, layer 1): its title, when, how long, and
 * who; each member invited is sent the invitation with the notice line, quoted here as they will
 * read it; people outside the organization are the reader's to tell, which the dialog says.
 */
export function ScheduleMeetingDialog({
  at,
  invite,
  open,
  onOpenChange,
}: {
  at: OnCase;
  /** Whether OfRecord sends invitations here; paused, the dialog adds a meeting and its attendees. */
  invite: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {open && <ScheduleForm at={at} invite={invite} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function ScheduleForm({ at, invite, onDone }: { at: OnCase; invite: boolean; onDone: () => void }) {
  const id = useId();
  const session = useSession();
  const navigate = useNavigate();
  const { projectSlug } = useParams({ strict: false });
  const members = (useQuery(memberList).data?.items ?? []).filter(
    (m) => m.status === "active" && m.actor_id !== session.actor.id,
  );
  const settings = useQuery(organizationSettingsOptions).data;
  const notice = settings?.meetings.notice_text ?? settings?.meetings_default.notice_text;
  const create = useWrite("create-meeting", { invalidates: [keys.context(at.case_id)] });
  const form = useForm({
    defaultValues: {
      title: "",
      starts: localInput(startsOf(new Date())),
      minutes: "30",
      invited: [] as string[],
      others: "",
    },
    onSubmit: async ({ value }) => {
      // Read in the zone times are shown in, as the field shows it (review R2-S5).
      const startsAt = instantOfInput(value.starts) ?? new Date(Number.NaN);
      const meeting = await create.mutateAsync({
        ...at,
        title: value.title,
        starts_at: startsAt.toISOString(),
        ends_at: new Date(startsAt.getTime() + Number(value.minutes) * 60_000).toISOString(),
        ...(invite ? {} : { send_invitation: false }),
        attendees: [
          ...value.invited.map((actor_id) => ({ actor_id })),
          ...emailsIn(value.others).map((email) => ({ name: email.split("@")[0] ?? email, email })),
        ],
      });
      onDone();
      if (projectSlug)
        await navigate({
          to: "/projects/$projectSlug/cases/$caseId/meetings/$meetingId",
          params: { projectSlug, caseId: at.case_id, meetingId: meeting.id },
        });
    },
  });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      <DialogHeader>
        <DialogTitle>{invite ? "Schedule meeting" : "Add meeting"}</DialogTitle>
        <DialogDescription>
          A meeting about this case. Its notes and transcript stay with it.
        </DialogDescription>
      </DialogHeader>
      <form.Field name="title">
        {(field) => (
          <TextField
            id={`${id}-title`}
            label="Title"
            required
            maxLength={200}
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value)}
            problem={problemAt(create.error, "title")}
          />
        )}
      </form.Field>
      <div className="flex gap-3 max-sm:flex-col">
        <form.Field name="starts">
          {(field) => (
            <TextField
              id={`${id}-starts`}
              label="When"
              type="datetime-local"
              required
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
              problem={problemAt(create.error, "starts_at")}
            />
          )}
        </form.Field>
        <form.Field name="minutes">
          {(field) => (
            <Select
              id={`${id}-minutes`}
              label="How long"
              value={field.state.value}
              onChange={field.handleChange}
            >
              {selectOptions(durations)}
            </Select>
          )}
        </form.Field>
      </div>
      {members.length > 0 && (
        <form.Field name="invited">
          {(field) => (
            <FieldSet className="gap-1">
              <FieldLegend variant="label">{invite ? "Invite" : "Attendees"}</FieldLegend>
              <div className="flex max-h-40 flex-col overflow-y-auto">
                {members.map((m) => (
                  <Check
                    key={m.actor_id}
                    id={`${id}-${m.actor_id}`}
                    label={m.display_name}
                    checked={field.state.value.includes(m.actor_id)}
                    onChange={(checked) =>
                      field.handleChange(
                        checked
                          ? [...field.state.value, m.actor_id]
                          : field.state.value.filter((a) => a !== m.actor_id),
                      )
                    }
                  />
                ))}
              </div>
            </FieldSet>
          )}
        </form.Field>
      )}
      {invite && (
        <form.Field name="others">
          {(field) => (
            <TextareaField
              id={`${id}-others`}
              label="People outside the organization"
              rows={2}
              placeholder="ana@ferncliff.org"
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
              description="OfRecord does not email them. Tell them yourself, with the notice below. Capture stays off while anyone outside the organization is invited."
              problem={problemAt(create.error, "attendees")}
            />
          )}
        </form.Field>
      )}
      {invite && notice && (
        <div className="flex flex-col gap-1 text-sm">
          <p className="text-muted-foreground">
            Members you invite get this notice with the invitation:
          </p>
          <blockquote className="border-l-2 pl-3 text-muted-foreground">{notice}</blockquote>
        </div>
      )}
      {create.error && !problemAt(create.error, "title") && <ErrorMessage error={create.error} />}
      <DialogFooter>
        <form.Subscribe selector={(s) => s.isSubmitting}>
          {(submitting) => (
            <Button type="submit" touch disabled={submitting}>
              {submitting ? "Adding…" : invite ? "Schedule" : "Add"}
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  );
}
