import { type ChecksCeiling, checksCeilings } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { TextField, useProblems } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { ceilingLabels } from "@/lib/format";
import { keys } from "@/lib/keys";
import { ceilingLine, ceilingSentences, ceilingWith, loosens } from "@/lib/organization-settings";
import { mayRun, useSession } from "@/lib/session";
import { organizationSettingsOptions } from "@/lib/tables";
import { useUndoableWrite } from "@/lib/writes";
import { AssistantRow } from "./assistant-setting";
import { CalendarSection } from "./calendar";
import { MeetingPlatformSection } from "./meeting-platform-settings";
import { RemindersSection } from "./reminders";
import { SettingRow } from "./setting-row";
import { SettingsLayout, useOfflineReason } from "./settings-layout";
import { SlackWorkspacesSection } from "./slack-workspaces";

type Settings = Output<"get-organization-settings">;
const NOT_SET = "";

/**
 * The Organization's settings (docs/client-architecture.md, Settings; wave 7, SA-8), as Linear's
 * Workspace page: General first, its name and address name, then one row per setting with what is
 * in force in a line and its control at the row's end; the working calendar, the reminders, the
 * meetings, and Slack after. A reader who may not change them reads the lines alone.
 */
export function OrganizationPage() {
  const settings = useSuspenseQuery(organizationSettingsOptions).data;
  const session = useSession();
  const manages = mayRun(session, "update-organization-settings");
  return (
    <SettingsLayout section="Organization">
      <Section title="General">
        <div className="flex flex-col">
          <NameRow manages={mayRun(session, "update-organization")} />
          <SettingRow
            id="organization-slug"
            label="Address name"
            line={`${session.organization.slug}. Set when the organization was made; every address holds it, so it does not change.`}
          />
        </div>
      </Section>
      <CalendarSection calendar={settings.calendar} manages={manages} />
      <RemindersSection settings={settings} manages={manages} />
      <Section title="Checks and the assistant">
        <div className="flex flex-col">
          <CeilingRow settings={settings} manages={manages} />
          <AssistantRow settings={settings} manages={manages} />
        </div>
      </Section>
      <MeetingPlatformSection settings={settings} manages={manages} />
      <SlackWorkspacesSection />
    </SettingsLayout>
  );
}

/**
 * The organization's name, with Rename for whoever manages it: the field in place, Save, and Cancel
 * or Escape; renamed, a toast with Undo, which names it as it was.
 */
function NameRow({ manages }: { manages: boolean }) {
  const session = useSession();
  const name = session.organization.name;
  const [renaming, setRenaming] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const offline = useOfflineReason();
  const rename = useUndoableWrite("update-organization", {
    invalidates: [keys.session()],
    undo: (input) => ({
      title: `Organization renamed to ${input.name}`,
      revert: (send) => send("update-organization", { name }),
    }),
  });
  const { problems, unshown } = useProblems(rename.error, [["name", "organization-name"]]);
  const close = () => {
    setRenaming(false);
    rename.reset();
    requestAnimationFrame(() => renameButton.current?.focus());
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const typed = String(new FormData(event.currentTarget).get("name") ?? "");
    rename.mutate({ name: typed }, { onSuccess: close });
  };
  return (
    <SettingRow
      id="organization-name-row"
      label="Name"
      line={name}
      control={
        manages &&
        !renaming && (
          <Button
            ref={renameButton}
            variant="outline"
            size="sm"
            touch
            className="w-full"
            aria-label="Rename the organization"
            onClick={() => setRenaming(true)}
          >
            Rename
          </Button>
        )
      }
    >
      {renaming && (
        <form
          noValidate
          aria-label="Rename the organization"
          className="flex flex-col gap-2 md:flex-row md:items-end"
          onSubmit={submit}
          onKeyDown={(event) => event.key === "Escape" && close()}
        >
          <TextField
            id="organization-name"
            name="name"
            label="Name"
            defaultValue={name}
            problem={problems.name}
            autoFocus
          />
          <div className="flex gap-2">
            <CommandButton
              type="submit"
              touch
              pending={rename.isPending}
              aria-describedby={offline}
            >
              Save
            </CommandButton>
            <Button variant="ghost" touch onClick={close}>
              Cancel
            </Button>
          </div>
          {unshown && <ErrorMessage error={unshown} />}
        </form>
      )}
    </SettingRow>
  );
}

/**
 * The check ceiling (wave 7, SA-8): what is in force in a line, and the select at the row's end of
 * "Not set" and each value up to the profile's, with a stored value above it, which the server
 * keeps until the profile rises. Tightening is saved as it is chosen, said in a toast with Undo;
 * loosening asks once first, naming what checks will start doing, since a looser ceiling acts at
 * once and a check could act inside an Undo's window (ADR 0003, section 5).
 */
function CeilingRow({ settings, manages }: { settings: Settings; manages: boolean }) {
  const stored = settings.checks_ceiling;
  const before = useRef(stored);
  const [asking, setAsking] = useState<ChecksCeiling | null | undefined>(undefined);
  const offline = useOfflineReason();
  const save = useUndoableWrite("update-organization-settings", {
    // The ceiling in force decides what each process's report says of its checks.
    invalidates: [keys.organizationSettings(), keys.lists("processes")],
    undo: (input) => {
      const was = before.current;
      return {
        title: `Check ceiling set to ${input.checks_ceiling ? ceilingLabels[input.checks_ceiling].toLowerCase() : "not set"}`,
        revert: (send) => send("update-organization-settings", { checks_ceiling: was }),
      };
    },
  });
  const allowed = checksCeilings.slice(
    0,
    checksCeilings.indexOf(settings.checks_ceiling_profile) + 1,
  );
  const offered = stored && !allowed.includes(stored) ? [...allowed, stored] : allowed;
  const send = (to: ChecksCeiling | null) => {
    before.current = stored;
    setAsking(undefined);
    save.mutate({ checks_ceiling: to });
  };
  const choose = (value: string) => {
    const to = value === NOT_SET ? null : (value as ChecksCeiling);
    if (to === stored) return;
    if (loosens(settings, to)) setAsking(to);
    else send(to);
  };
  return (
    <SettingRow
      id="checks-ceiling-row"
      label="Check ceiling"
      line={ceilingLine(settings)}
      control={
        manages && (
          <NativeSelect
            id="checks-ceiling"
            aria-labelledby="checks-ceiling-row-label"
            aria-describedby={
              offline ? `checks-ceiling-row-line ${offline}` : "checks-ceiling-row-line"
            }
            value={asking === undefined ? (stored ?? NOT_SET) : (asking ?? NOT_SET)}
            disabled={save.isPending}
            onChange={(event) => choose(event.target.value)}
            data-touch
            className="w-full"
          >
            <NativeSelectOption value={NOT_SET}>Not set</NativeSelectOption>
            {offered.map((c) => (
              <NativeSelectOption key={c} value={c}>
                {ceilingLabels[c]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )
      }
    >
      {asking !== undefined && (
        <InlineConfirm
          text={`From now on: ${ceilingSentences[ceilingWith(settings, asking)]}`}
          action="Allow"
          destructive={false}
          pending={save.isPending}
          describedBy={offline}
          onConfirm={() => send(asking)}
          onCancel={() => setAsking(undefined)}
        />
      )}
      {save.error && <ErrorMessage error={save.error} />}
    </SettingRow>
  );
}
