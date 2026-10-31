import { FieldLegend, FieldSet } from "@ofrecord/ui/components/field";
import { useForm } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useId } from "react";
import {
  Check,
  Select,
  selectOptions,
  TextareaField,
  TextField,
  useProblems,
} from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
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
 * read it; people outside the organization are the reader's to tell, which the dialog says. A
 * `FormDialog`: Escape keeps what was typed, Cancel discards it, and once added it closes and the
 * meeting opens (the layer's history entry gives way to the meeting's).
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
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      subject={at.case_id}
      title={invite ? "Schedule meeting" : "Add meeting"}
      description="A meeting about this case. Its notes and transcript stay with it."
    >
      <ScheduleForm at={at} invite={invite} open={open} onDone={() => onOpenChange(false)} />
    </FormDialog>
  );
}

function ScheduleForm({
  at,
  invite,
  open,
  onDone,
}: {
  at: OnCase;
  invite: boolean;
  open: boolean;
  onDone: () => void;
}) {
  const id = useId();
  const session = useSession();
  const navigate = useNavigate();
  const { projectSlug } = useParams({ strict: false });
  // Read once it opens: a dialog kept on the page reads nothing while closed.
  const members = (useQuery({ ...memberList, enabled: open }).data?.items ?? []).filter(
    (m) => m.status === "active" && m.actor_id !== session.actor.id,
  );
  const settings = useQuery({ ...organizationSettingsOptions, enabled: open }).data;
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
      form.reset();
      onDone();
      if (projectSlug)
        await navigate({
          to: "/projects/$projectSlug/cases/$caseId/meetings/$meetingId",
          params: { projectSlug, caseId: at.case_id, meetingId: meeting.id },
        });
    },
  });
  // The suggested start is the next slot from when it opens, not from when the page drew the form;
  // a start the reader set is kept.
  useEffect(() => {
    if (open && !form.getFieldMeta("starts")?.isDirty)
      form.setFieldValue("starts", localInput(startsOf(new Date())), { dontUpdateMeta: true });
  }, [open, form]);
  const { problems, unshown } = useProblems(create.error, [
    ["title", `${id}-title`],
    ["starts_at", `${id}-starts`],
    ["attendees", `${id}-others`],
  ]);
  return (
    <DialogForm
      form={form}
      label={invite ? "Schedule meeting" : "Add meeting"}
      act={invite ? "Schedule" : "Add"}
      pending={create.isPending}
      error={unshown}
    >
      <form.Field name="title">
        {(field) => (
          <TextField
            id={`${id}-title`}
            label="Title"
            required
            maxLength={200}
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value)}
            problem={problems.title}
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
              problem={problems.starts_at}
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
              problem={problems.attendees}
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
    </DialogForm>
  );
}
