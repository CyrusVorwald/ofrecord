import { type ChecksCeiling, checksCeilings } from "@ofrecord/schemas/lists";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { ceilingLabels } from "@/lib/format";
import { keys } from "@/lib/keys";
import type { SlackInstallReturn } from "@/lib/notifications";
import { ceilingLine, ceilingSentences, ceilingWith, loosens } from "@/lib/organization-settings";
import { mayRun, useSession } from "@/lib/session";
import { organizationSettingsOptions } from "@/lib/tables";
import { useUndoableWrite } from "@/lib/writes";
import { AssistantRow } from "./assistant-setting";
import { CalendarSection } from "./calendar";
import { DocumentTypesSection } from "./document-types";
import { DefaultHomeViewSection } from "./home-view";
import { MeetingPlatformSection } from "./meeting-platform-settings";
import { NameSetting } from "./name-setting";
import { RemindersSection } from "./reminders";
import { SettingRow } from "./setting-row";
import { SettingsLayout, useOfflineReason } from "./settings-layout";
import { SlackWorkspacesSection } from "./slack-workspaces";

type Settings = Output<"get-organization-settings">;
const NOT_SET = "";

/**
 * The Organization's settings (docs/client/settings.md, Settings; wave 7, SA-8), as Linear's
 * Workspace page: General first, its name and address name, then one row per setting with what is
 * in force in a line and its control at the row's end; the working calendar, the reminders, the
 * meetings, and Slack after. A reader who may not change them reads the lines alone.
 */
export function OrganizationPage({
  slack,
  tenant,
}: {
  /** How Add to Slack came back: `added`, `cancelled` or `expired` (SA-12). */
  slack?: SlackInstallReturn | undefined;
  /** How connecting the Microsoft tenant came back. */
  tenant?: string | undefined;
}) {
  const settings = useSuspenseQuery(organizationSettingsOptions).data;
  const session = useSession();
  const manages = mayRun(session, "update-organization-settings");
  return (
    <SettingsLayout section="Organization">
      <Section title="General">
        <div className="flex flex-col">
          <NameRow manages={mayRun(session, "update-organization")} />
          <ShortNameRow manages={mayRun(session, "update-organization")} />
          <SettingRow
            id="organization-slug"
            label="Address name"
            line={`${session.organization.slug}. Set when the organization was made; every address holds it, so it does not change.`}
          />
        </div>
      </Section>
      {/* Every organization is made with one (owner, 22 October); the schema keeps null for old clients. */}
      {settings.calendar && <CalendarSection calendar={settings.calendar} manages={manages} />}
      <RemindersSection settings={settings} manages={manages} />
      <Section title="Checks and the assistant">
        <div className="flex flex-col">
          <CeilingRow settings={settings} manages={manages} />
          <AssistantRow settings={settings} manages={manages} />
        </div>
      </Section>
      <DefaultHomeViewSection stored={settings.default_home_view} manages={manages} />
      <DocumentTypesSection manages={mayRun(session, "update-document-type")} />
      <MeetingPlatformSection settings={settings} manages={manages} returned={tenant} />
      {mayRun(session, "add-chat-workspace") && <SlackWorkspacesSection returned={slack} />}
    </SettingsLayout>
  );
}

/**
 * The organization's name, an input always shown for whoever manages it, as Linear's workspace
 * name is: Enter or leaving it renames, Escape puts it back; renamed, a toast with Undo, which
 * names it as it was.
 */
function NameRow({ manages }: { manages: boolean }) {
  const name = useSession().organization.name;
  const rename = useUndoableWrite("update-organization", {
    invalidates: [keys.session()],
    undo: (input) => ({
      title: `Organization renamed to ${input.name}`,
      revert: (send) => send("update-organization", { name }),
    }),
  });
  return (
    <div id="organization-name-row" className="border-b py-3">
      <NameSetting
        id="organization-name"
        name={name}
        what="As every page and email names it."
        manages={manages}
        write={rename}
        send={(typed) => rename.mutate({ name: typed })}
      />
    </div>
  );
}

/**
 * The short name outside people's emails come from (wave 7, outside O1), "Kettle Basin via
 * OfRecord", where the full name would fill a phone's inbox row; empty uses the full name. Set as
 * the name is, with Undo.
 */
function ShortNameRow({ manages }: { manages: boolean }) {
  const { name, short_name: short } = useSession().organization;
  const set = useUndoableWrite("update-organization", {
    invalidates: [keys.session()],
    undo: (input) => ({
      title: input.short_name ? `Short name set to ${input.short_name}` : "Short name cleared",
      revert: (send) => send("update-organization", { name, short_name: short ?? null }),
    }),
  });
  return (
    <div id="organization-short-name-row" className="border-b py-3">
      <NameSetting
        id="organization-short-name"
        label="Short name"
        field="short_name"
        name={short ?? ""}
        what="Who outside people's emails are from, where space is short. Empty uses the name."
        manages={manages}
        write={set}
        send={(typed) => set.mutate({ name, short_name: typed.trim() || null })}
      />
    </div>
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
      controlId="checks-ceiling"
      label="Check ceiling"
      line={ceilingLine(settings)}
      control={
        manages && (
          <NativeSelect
            id="checks-ceiling"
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
      error={save.error}
      loosening={
        asking === undefined
          ? undefined
          : {
              question: "Allow a looser check ceiling?",
              text: `From now on: ${ceilingSentences[ceilingWith(settings, asking)]}`,
              action: "Allow",
              pending: save.isPending,
              onConfirm: () => send(asking),
              onCancel: () => setAsking(undefined),
            }
      }
    />
  );
}
