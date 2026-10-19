import { type ChecksCeiling, checksCeilings } from "@ofrecord/schemas/lists";
import { operations } from "@ofrecord/schemas/operations";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { type Fact, Facts } from "@/components/facts";
import { Select, selectOptions } from "@/components/fields";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { ceilingLabels } from "@/lib/format";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import { organizationSettingsOptions } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { AssistantSection } from "./assistant-setting";
import { CalendarSection } from "./calendar";
import { MeetingPlatformSection } from "./meeting-platform-settings";
import { RemindersSection } from "./reminders";
import { SettingsLayout, useOfflineReason } from "./settings-layout";
import { SlackWorkspacesSection } from "./slack-workspaces";

type Settings = Output<"get-organization-settings">;
const NOT_SET = "Not set";
const CONFIRMATION = "ceiling-confirmation";

/**
 * The Organization's settings (docs/client-architecture.md, Settings): the working calendar, the
 * reminders, the check ceiling, and Slack; the check ceiling, what it
 * means when not set, the most this deployment allows, and what is in force; the ceiling set by a
 * reader who may run `update-organization-settings`, and read as text by anyone else.
 */
export function OrganizationPage() {
  const settings = useSuspenseQuery(organizationSettingsOptions).data;
  const manages = mayRun(useSession(), "update-organization-settings");
  const stored = settings.checks_ceiling;
  return (
    <SettingsLayout section="Organization">
      <CalendarSection calendar={settings.calendar} manages={manages} />
      <RemindersSection settings={settings} manages={manages} />
      <Section title="Checks">
        <Facts
          facts={[
            ["When not set", ceilingLabels[settings.checks_ceiling_default]],
            ["This deployment allows at most", ceilingLabels[settings.checks_ceiling_profile]],
            ["In force", ceilingLabels[settings.checks_ceiling_in_force]],
            ...(manages
              ? []
              : [["Check ceiling", stored ? ceilingLabels[stored] : NOT_SET] as Fact]),
          ]}
        />
        {manages && <CeilingForm settings={settings} />}
      </Section>
      <AssistantSection settings={settings} manages={manages} />
      <MeetingPlatformSection settings={settings} manages={manages} />
      <SlackWorkspacesSection />
    </SettingsLayout>
  );
}

/**
 * The check ceiling as a native select: Not set, then each value up to the profile's, and a stored
 * value above it, which the server keeps until the profile rises; Save, described by the
 * registry's confirmation, disabled while the select holds what is stored, and the server's
 * refusal under it. The form stays as it is through a save, focus on Save, and the facts above
 * show what the save put in force.
 */
function CeilingForm({ settings }: { settings: Settings }) {
  const stored = settings.checks_ceiling;
  // The reader's choice until a save stores it; the stored value, as another tab may change it, before.
  const [chosen, setChosen] = useState<string>();
  const value = chosen ?? stored ?? "";
  const save = useWrite("update-organization-settings", {
    // The ceiling in force decides what each process's report says of its checks.
    invalidates: [keys.organizationSettings(), keys.lists("processes")],
  });
  const offline = useOfflineReason();
  const allowed = checksCeilings.slice(
    0,
    checksCeilings.indexOf(settings.checks_ceiling_profile) + 1,
  );
  const offered = stored && !allowed.includes(stored) ? [...allowed, stored] : allowed;
  return (
    <form
      noValidate
      aria-label="Check ceiling"
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(
          { checks_ceiling: (value || null) as ChecksCeiling | null },
          { onSuccess: () => setChosen(undefined) },
        );
      }}
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <Select id="checks-ceiling" label="Check ceiling" value={value} onChange={setChosen}>
          <NativeSelectOption value="">{NOT_SET}</NativeSelectOption>
          {selectOptions(offered.map((c) => [c, ceilingLabels[c]]))}
        </Select>
        <CommandButton
          type="submit"
          touch
          pending={save.isPending}
          disabled={value === (stored ?? "")}
          aria-describedby={offline ? `${CONFIRMATION} ${offline}` : CONFIRMATION}
        >
          Save
        </CommandButton>
      </div>
      <p id={CONFIRMATION} className="text-muted-foreground">
        {operations["update-organization-settings"].confirmation}
      </p>
      {save.error && <ErrorMessage error={save.error} />}
    </form>
  );
}
