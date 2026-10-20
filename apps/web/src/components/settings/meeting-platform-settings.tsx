import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useForm } from "@tanstack/react-form";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Facts } from "@/components/facts";
import { problemAt, Select, TextField } from "@/components/fields";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { useNativeMeetings } from "@/lib/meetings";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

type Settings = Output<"get-organization-settings">;
const choices = { "": "Not set", on: "Allowed", off: "Not allowed" } as const;
type Choice = keyof typeof choices;
const choiceOf = (setting: boolean | null): Choice =>
  setting === null ? "" : setting ? "on" : "off";

/**
 * Meetings' calendars and Teams (wave 6, slice C; ADR 0018, sections 2 and 9): whether people may
 * connect their own calendar, read only, on in SaaS and off in a boundary until an administrator
 * turns it on; and the Microsoft tenant whose Teams meetings may be linked, recorded once an
 * administrator has granted OfRecord's app consent there (docs/deployment-profiles.md, Teams
 * transcripts and calendars); and the Case mailbox in that tenant, which mail forwarded or copied to
 * a case's plus address lands on that case from (wave 6, slice K2). Read as text by anyone else.
 */
export function MeetingPlatformSection({
  settings,
  manages,
}: {
  settings: Settings;
  manages: boolean;
}) {
  const { meetings, meetings_default: fallback } = settings;
  const native = useNativeMeetings();
  return (
    <Section title="Meetings">
      <Facts
        facts={[
          ...(native
            ? [
                [
                  "Calendars",
                  (meetings.calendar_reading ?? fallback.calendar_reading)
                    ? "People may connect their own, read only"
                    : "Not allowed",
                ] as [string, string],
              ]
            : []),
          ["Microsoft tenant", meetings.teams_tenant_id ?? fallback.teams_tenant_id ?? "Not set"],
          ...(settings.case_mailbox_available
            ? [["Case mailbox", settings.case_mailbox ?? "Not set"] as [string, string]]
            : []),
        ]}
      />
      {manages && <MeetingPlatformForm settings={settings} native={native} />}
    </Section>
  );
}

function MeetingPlatformForm({ settings, native }: { settings: Settings; native: boolean }) {
  const offline = useOfflineReason();
  const save = useWrite("update-organization-settings", {
    invalidates: [keys.organizationSettings(), keys.calendarConnections()],
  });
  const form = useForm({
    defaultValues: {
      calendar: choiceOf(settings.meetings.calendar_reading),
      tenant: settings.meetings.teams_tenant_id ?? "",
      mailbox: settings.case_mailbox ?? "",
    },
    onSubmit: async ({ value }) => {
      await save.mutateAsync({
        meetings: {
          ...(native
            ? { calendar_reading: value.calendar === "" ? null : value.calendar === "on" }
            : {}),
          teams_tenant_id: value.tenant.trim() || null,
        },
        ...(settings.case_mailbox_available ? { case_mailbox: value.mailbox.trim() || null } : {}),
      });
    },
  });
  return (
    <form
      noValidate
      aria-label="Meetings"
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      {native && (
        <form.Field name="calendar">
          {(field) => (
            <Select
              id="calendar-reading"
              label="People may connect a calendar"
              value={field.state.value}
              onChange={(v) => field.handleChange(v as Choice)}
            >
              {(Object.keys(choices) as Choice[]).map((c) => (
                <NativeSelectOption key={c} value={c}>
                  {choices[c]}
                </NativeSelectOption>
              ))}
            </Select>
          )}
        </form.Field>
      )}
      <form.Field name="tenant">
        {(field) => (
          <TextField
            id="teams-tenant"
            label="Microsoft tenant id"
            placeholder="72f988bf-86f1-41af-91ab-2d7cd011db47"
            value={field.state.value}
            onChange={(e) => field.handleChange(e.target.value)}
            description="Only meetings in this tenant can be linked. Set it once OfRecord's app is allowed there."
            problem={problemAt(save.error, "meetings.teams_tenant_id")}
          />
        )}
      </form.Field>
      {settings.case_mailbox_available && (
        <form.Field name="mailbox">
          {(field) => (
            <TextField
              id="case-mailbox"
              label="Case mailbox"
              placeholder="cases@agency.gov"
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
              description="A shared mailbox in this tenant. Mail forwarded or copied to cases+<project>-<number>@ its domain lands on that case."
              problem={problemAt(save.error, "case_mailbox")}
            />
          )}
        </form.Field>
      )}
      <form.Subscribe selector={(s) => s.isSubmitting}>
        {(submitting) => (
          <CommandButton
            type="submit"
            touch
            className="self-start"
            pending={submitting}
            aria-describedby={offline || undefined}
            aria-label="Save meeting settings"
          >
            Save
          </CommandButton>
        )}
      </form.Subscribe>
      {save.error && !problemAt(save.error, "meetings.teams_tenant_id") && (
        <ErrorMessage error={save.error} />
      )}
    </form>
  );
}
