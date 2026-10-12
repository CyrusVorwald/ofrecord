import { type HeldNoticeKind, notificationModes } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { Select } from "@/components/fields";
import { Section } from "@/components/section";
import type { Input, Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import {
  AT_ONCE_REASON,
  atOnceLabels,
  browserTimeZone,
  heldKindLabels,
  kindsFor,
  modeLabels,
  notificationPreferencesOptions,
  summaryLine,
  timeZones,
} from "@/lib/notifications";
import { useSession } from "@/lib/session";
import { useWrite } from "@/lib/writes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";
import { TeamsSection } from "./teams";

type Preferences = Output<"get-notification-preferences">;
type Change = Input<"update-notification-preferences">;
type Mode = Preferences["mentioned"];

const AT_ONCE = "notifications-at-once";

/**
 * Notifications (docs/client-architecture.md, Settings), as Linear's and GitHub's notification
 * settings are: a row for each kind the reader may change and is ever told of, with At once, Daily summary, and Off,
 * which saves as it is chosen; the kinds always sent at once, with why; and when the summary comes,
 * by the time zone the reader's browser reported or they chose. A choice shows as made while it is
 * sent, and a refusal puts the stored value back and shows under the control that sent it.
 */
export function NotificationsPage() {
  const preferences = useSuspenseQuery(notificationPreferencesOptions).data;
  const kinds = kindsFor(useSession());
  const queryClient = useQueryClient();
  const save = useWrite("update-notification-preferences", {
    invalidates: [keys.notificationPreferences(), keys.session()],
  });
  const [failed, setFailed] = useState<{ on: keyof Change; error: Error }>();
  const offline = useOfflineReason();
  const choose = (on: keyof Change, change: Change) => {
    queryClient.setQueryData<Preferences>(
      keys.notificationPreferences(),
      // A change names only what it sets, each with a value.
      (stored) => stored && { ...stored, ...(change as Partial<Preferences>) },
    );
    setFailed(undefined);
    save.mutate(change, { onError: (error) => setFailed({ on, error }) });
  };
  const problem = (on: keyof Change) => failed?.on === on && <ErrorMessage error={failed.error} />;
  return (
    <SettingsLayout section="Notifications">
      <Section title="Email">
        <p className="text-muted-foreground">
          Every notice appears in your inbox; these choose email. The daily summary puts them in one
          email each morning.
        </p>
        <ul aria-label="Notices you choose" className="flex flex-col divide-y rounded-lg border">
          {kinds.map((kind) => (
            <li key={kind} className="flex flex-col gap-2 p-3">
              <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                <div className="flex min-w-0 flex-col">
                  <span className="font-medium">{heldKindLabels[kind].label}</span>
                  <span className="text-muted-foreground">{heldKindLabels[kind].description}</span>
                </div>
                <ModeControl
                  kind={kind}
                  value={preferences[kind]}
                  disabled={offline !== undefined}
                  describedBy={offline}
                  onChange={(mode) => choose(kind, { [kind]: mode })}
                />
              </div>
              {problem(kind)}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Always sent at once">
        <p id={AT_ONCE} className="text-muted-foreground">
          {AT_ONCE_REASON}
        </p>
        <ul aria-describedby={AT_ONCE} className="flex list-disc flex-col gap-1 pl-5">
          {preferences.always_at_once.map((kind) => (
            <li key={kind}>{atOnceLabels[kind]}</li>
          ))}
        </ul>
      </Section>
      <Section title="Daily summary">
        <TimeZone
          preferences={preferences}
          onChoose={(zone) => choose("time_zone", { time_zone: zone })}
        />
        {problem("time_zone")}
      </Section>
      <TeamsSection />
    </SettingsLayout>
  );
}

/**
 * At once, Daily summary, and Off as one segmented control: native radios under a legend naming
 * the kind, so the arrow keys move the choice and a screen reader says which is chosen; 44 px tall
 * and the row's width on a phone.
 */
function ModeControl({
  kind,
  value,
  disabled,
  describedBy,
  onChange,
}: {
  kind: HeldNoticeKind;
  value: Mode;
  disabled: boolean;
  describedBy: string | undefined;
  onChange: (mode: Mode) => void;
}) {
  return (
    <fieldset
      aria-describedby={describedBy}
      className="flex shrink-0 rounded-md bg-muted p-0.5 md:inline-flex"
    >
      <legend className="sr-only">{heldKindLabels[kind].label}</legend>
      {notificationModes.map((mode) => (
        <label
          key={mode}
          className="flex flex-1 cursor-pointer items-center justify-center rounded-sm px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground has-checked:bg-background has-checked:text-foreground has-checked:shadow-xs has-focus-visible:ring-2 has-focus-visible:ring-ring has-disabled:cursor-not-allowed has-disabled:opacity-50 max-md:min-h-11 md:h-7 md:flex-none"
        >
          <input
            type="radio"
            name={`notice-${kind}`}
            value={mode}
            checked={value === mode}
            disabled={disabled}
            onChange={() => onChange(mode)}
            className="sr-only"
          />
          {modeLabels[mode]}
        </label>
      ))}
    </fieldset>
  );
}

/**
 * When the summary comes, by the time zone in force, UTC until the browser reports one; the zone
 * as a select of every zone the browser knows, and, where the device's own differs, a button to
 * use it. Each saves as it is chosen.
 */
function TimeZone({
  preferences,
  onChoose,
}: {
  preferences: Preferences;
  onChoose: (zone: string) => void;
}) {
  const offline = useOfflineReason();
  const zone = preferences.time_zone;
  const device = browserTimeZone();
  return (
    <div className="flex flex-col gap-3">
      <p>
        {summaryLine(zone, preferences.summary_hour)}
        {zone === null && (
          <span className="text-muted-foreground">
            {" "}
            Your browser has not reported your time zone yet.
          </span>
        )}
      </p>
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <Select
          id="time-zone"
          label="Time zone"
          value={zone ?? "UTC"}
          disabled={offline !== undefined}
          onChange={onChoose}
          className="md:max-w-xs"
        >
          {timeZones(zone ?? "UTC").map((z) => (
            <NativeSelectOption key={z} value={z}>
              {z}
            </NativeSelectOption>
          ))}
        </Select>
        {device && device !== zone && (
          <Button
            type="button"
            variant="outline"
            touch
            aria-disabled={offline !== undefined || undefined}
            onClick={() => offline === undefined && onChoose(device)}
          >
            Use {device}
          </Button>
        )}
      </div>
    </div>
  );
}
