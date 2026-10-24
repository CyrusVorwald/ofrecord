import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { InlineConfirm } from "@/components/inline-confirm";
import { Section } from "@/components/section";
import { TimeZonePicker } from "@/components/time-zone-picker";
import type { Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { browserTimeZone, notificationPreferencesOptions } from "@/lib/notifications";
import { useSession } from "@/lib/session";
import { say } from "@/lib/toasts";
import { useUndoableWrite, useWrite } from "@/lib/writes";
import { RenameRow } from "./rename-row";
import { SettingRow } from "./setting-row";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Preferences = Output<"get-notification-preferences">;

const two = (n: number) => String(n).padStart(2, "0");

/**
 * Your profile (wave 7, SA-13), as Linear's Profile and Slack's Account pages: your name, which
 * you change, the address you sign in with, the time zone every time is shown in, and signing out
 * of every other session.
 */
export function ProfilePage() {
  const session = useSession();
  const preferences = useSuspenseQuery(notificationPreferencesOptions).data;
  const name = session.actor.display_name;
  const rename = useUndoableWrite("update-my-profile", {
    invalidates: [keys.session()],
    undo: (input) => ({
      title: `Your name is now ${input.display_name}`,
      revert: (send) => send("update-my-profile", { display_name: name }),
    }),
  });
  const zone = useWrite("update-notification-preferences", {
    invalidates: [keys.notificationPreferences(), keys.session()],
  });
  return (
    <SettingsLayout section="Profile">
      <Section title="You">
        <div className="flex flex-col">
          <RenameRow
            id="profile-name"
            name={name}
            what="Change your name"
            manages
            write={rename}
            field="display_name"
            send={(typed, done) => rename.mutate({ display_name: typed }, { onSuccess: done })}
          />
          {session.member && (
            <SettingRow
              id="profile-email"
              label="Email"
              line={`${session.member.email}. You sign in and are emailed at this address, the one your identity provider verified.`}
            />
          )}
        </div>
      </Section>
      <Section title="Time zone">
        <TimeZone preferences={preferences} onChoose={(time_zone) => zone.mutate({ time_zone })} />
        {zone.error && <ErrorMessage error={zone.error} />}
      </Section>
      <Section title="Sessions">
        <OtherSessions />
      </Section>
    </SettingsLayout>
  );
}

/**
 * Sign out of other sessions, as Slack's Account page offers it ("Lost your phone?"): asked first in
 * place, then sent and confirmed by the server, never undone, since a session ended cannot be given
 * back; the toast says how many it ended.
 */
function OtherSessions() {
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const offline = useOfflineReason();
  const end = useWrite("end-other-sessions", { invalidates: [] });
  const close = () => {
    setAsking(false);
    end.reset();
    requestAnimationFrame(() => button.current?.focus());
  };
  return (
    <SettingRow
      id="profile-sessions"
      label="Other sessions"
      line="Signed in somewhere you no longer use, such as a shared computer? Sign out of this organization everywhere but here. Connected apps and assistants stay connected."
      control={
        !asking && (
          <Button ref={button} variant="outline" touch onClick={() => setAsking(true)}>
            Sign out of other sessions
          </Button>
        )
      }
    >
      {asking && (
        <InlineConfirm
          text={operations["end-other-sessions"].confirmation}
          action="Sign out of other sessions"
          pending={end.isPending}
          error={end.error}
          describedBy={offline}
          onConfirm={() =>
            end.mutate(
              {},
              {
                onSuccess: ({ ended }) => {
                  say(
                    ended === 0
                      ? "You were signed in nowhere else"
                      : `Signed out of ${ended} other ${ended === 1 ? "session" : "sessions"}`,
                  );
                  close();
                },
              },
            )
          }
          onCancel={close}
        />
      )}
    </SettingRow>
  );
}

/**
 * The reader's time zone, which every time OfRecord shows them and their daily summary keep, UTC
 * until the browser reports one: a select of every zone the browser knows, and, where the
 * device's own differs, a button to use it. Each saves as it is chosen.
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
      <p className="text-sm text-pretty text-muted-foreground">
        Times show in this zone, and your daily summary comes at {two(preferences.summary_hour)}:00
        in it.
        {zone === null && " Your browser has not reported your time zone yet."}
      </p>
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <TimeZonePicker
          id="time-zone"
          label="Time zone"
          value={zone ?? "UTC"}
          disabled={offline !== undefined}
          onChange={onChoose}
          className="md:max-w-sm"
        />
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
