import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Facts } from "@/components/facts";
import { Select, TextField, useProblems } from "@/components/fields";
import { Section } from "@/components/section";
import { apiFetch, type Output } from "@/lib/api";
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
 * turns it on; and the Microsoft tenant whose Teams meetings, messages, and mail OfRecord's app
 * reads, connected by an administrator's consent on Microsoft's own page and never typed (static
 * review SB-1; docs/deployment-profiles.md, Microsoft 365 context and search); and the Case mailbox in that tenant, which mail forwarded or copied to
 * a case's plus address lands on that case from (wave 6, slice K2). Read as text by anyone else.
 */
/** What Microsoft's return said, by the address it came back to (wave 7, SA-12). */
const tenantWords: Record<string, string> = {
  connected: "The Microsoft tenant is connected.",
  declined: "Microsoft's consent was declined. Nothing changed.",
  expired: "That Microsoft sign-in has expired or is not yours. Choose Connect again.",
  taken: "Another organization already uses that Microsoft tenant.",
};

export function MeetingPlatformSection({
  settings,
  manages,
  returned,
}: {
  settings: Settings;
  manages: boolean;
  returned?: string | undefined;
}) {
  const { meetings, meetings_default: fallback } = settings;
  const native = useNativeMeetings();
  return (
    <Section id="meetings" title="Meetings">
      {returned && tenantWords[returned] && (
        <p role="status" className="text-sm">
          {tenantWords[returned]}
        </p>
      )}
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
          // The organization's own tenant, else "Not connected" with the deployment's as a hint,
          // never shown as the value beside Connect (wave 7, SA-8).
          ["Microsoft tenant", meetings.teams_tenant_id ?? "Not connected"],
          ...(settings.case_mailbox_available
            ? [["Case mailbox", settings.case_mailbox ?? "Not set"] as [string, string]]
            : []),
        ]}
      />
      {manages && <TenantControl settings={settings} />}
      {!meetings.teams_tenant_id && fallback.teams_tenant_id && (
        <p className="text-sm text-muted-foreground">
          This deployment's own tenant is {fallback.teams_tenant_id}.
        </p>
      )}
      {manages && <MeetingPlatformForm settings={settings} native={native} />}
    </Section>
  );
}

function MeetingPlatformForm({ settings, native }: { settings: Settings; native: boolean }) {
  const offline = useOfflineReason();
  const save = useWrite("update-organization-settings", {
    invalidates: [keys.organizationSettings(), keys.calendarConnections()],
  });
  // The case mailbox's problem at its field until it changes; what no field shows, under Save.
  const { problems, unshown } = useProblems(save.error, [["case_mailbox", "case-mailbox"]]);
  const form = useForm({
    defaultValues: {
      calendar: choiceOf(settings.meetings.calendar_reading),
      mailbox: settings.case_mailbox ?? "",
    },
    onSubmit: async ({ value }) => {
      await save.mutateAsync({
        meetings: {
          ...(native
            ? { calendar_reading: value.calendar === "" ? null : value.calendar === "on" }
            : {}),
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
        // A refusal shows at its field or under Save (`useProblems`).
        void form.handleSubmit().catch(() => {});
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
      {settings.case_mailbox_available && (
        <form.Field name="mailbox">
          {(field) => (
            <TextField
              id="case-mailbox"
              label="Case mailbox"
              placeholder="cases@agency.gov"
              value={field.state.value}
              onChange={(e) => field.handleChange(e.target.value)}
              description="A shared mailbox in this tenant. Mail forwarded or copied to a case's own address at it, shown on the case, lands on that case."
              problem={problems.case_mailbox}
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
            write={{ isPending: submitting }}
            aria-describedby={offline || undefined}
            aria-label="Save meeting settings"
          >
            Save
          </CommandButton>
        )}
      </form.Subscribe>
      {unshown && <ErrorMessage error={unshown} />}
    </form>
  );
}

/**
 * Connects the Microsoft tenant by its administrator's consent on Microsoft's page, which returns
 * here; or disconnects it, so another organization may connect it.
 */
function TenantControl({ settings }: { settings: Settings }) {
  const offline = useOfflineReason();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const disconnect = useWrite("disconnect-microsoft-tenant", {
    invalidates: [keys.organizationSettings()],
  });
  const claimed = settings.meetings.teams_tenant_id !== null;
  const connect = async () => {
    setStarting(true);
    setError(null);
    try {
      window.location.assign((await apiFetch("connect-microsoft-tenant", {})).authorize_url);
    } catch (e) {
      setError(e);
      setStarting(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <CommandButton
        type="button"
        touch
        variant="outline"
        className="self-start"
        write={{ isPending: claimed ? disconnect.isPending : starting }}
        aria-describedby={offline || undefined}
        onClick={() => (claimed ? disconnect.mutate({}) : void connect())}
      >
        {claimed ? "Disconnect Microsoft tenant" : "Connect Microsoft tenant"}
      </CommandButton>
      {(error ?? disconnect.error) ? <ErrorMessage error={error ?? disconnect.error} /> : null}
    </div>
  );
}
