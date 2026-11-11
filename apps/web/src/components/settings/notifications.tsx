import {
  type HeldNoticeKind,
  type NotificationMode,
  notificationModes,
} from "@ofrecord/schemas/lists";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { Section } from "@/components/section";
import { SegmentedChoice } from "@/components/segmented-choice";
import { textLink } from "@/components/tab-link";
import type { Input, Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import {
  AT_ONCE_REASON,
  atOnceLabels,
  heldKindLabels,
  kindsFor,
  modeLabels,
  notificationPreferencesOptions,
  type SlackSignInReturn,
  summaryLine,
} from "@/lib/notifications";
import { useSession } from "@/lib/session";
import { scopes, usePendingValue, useWrite } from "@/lib/writes";
import { ChatAccountsSection } from "./chat-accounts";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Preferences = Output<"get-notification-preferences">;
type Change = Input<"update-notification-preferences">;

const AT_ONCE = "notifications-at-once";

/** How each notice kind may be sent, in the order the control shows them. */
const modeChoices = notificationModes.map((mode) => ({ value: mode, label: modeLabels[mode] }));

/**
 * Notifications (docs/client/settings.md, Settings), as Linear's and GitHub's notification
 * settings are: a row for each kind the reader may change and is ever told of, with At once, Daily summary, and Off,
 * which saves as it is chosen; the kinds always sent at once, with why; and when the summary comes,
 * by the time zone the reader's browser reported or they chose. A choice shows as made while it is
 * sent, and a refusal puts the stored value back and shows under the control that sent it.
 */
export function NotificationsPage({
  slack,
}: {
  /** How Sign in with Slack came back: `connected` or `cancelled` (SA-12). */
  slack?: SlackSignInReturn | undefined;
}) {
  const stored = useSuspenseQuery(notificationPreferencesOptions).data;
  // The choices still being sent, laid over what was read in the order made; a refusal ends its
  // write, so the stored value shows again (web A-3).
  const sending = usePendingValue<Change>(scopes.notificationPreferences());
  // A change names only what it sets, each with a value; its modes lay over the stored modes.
  const preferences: Preferences = Object.assign({}, stored, ...sending, {
    modes: Object.assign({}, stored.modes, ...sending.map((change) => change.modes)),
  });
  const kinds = kindsFor(useSession());
  // One after another, so two quick choices are stored in the order made.
  const save = useWrite("update-notification-preferences", {
    invalidates: [keys.notificationPreferences(), keys.session()],
    scope: scopes.notificationPreferences(),
  });
  const [failed, setFailed] = useState<{ on: HeldNoticeKind; error: Error }>();
  const offline = useOfflineReason();
  const choose = (on: HeldNoticeKind, mode: NotificationMode) => {
    setFailed(undefined);
    save.mutate({ modes: { [on]: mode } }, { onError: (error) => setFailed({ on, error }) });
  };
  const problem = (on: HeldNoticeKind) =>
    failed?.on === on && <ErrorMessage error={failed.error} />;
  return (
    <SettingsLayout section="Notifications">
      {/* The chat channels first, as Linear's notification settings lead with them (parity P-C1). */}
      <ChatAccountsSection platform="slack" returned={slack} />
      <ChatAccountsSection platform="teams" />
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
                {/* At once, Daily summary, and Off, under a legend naming the kind. */}
                <SegmentedChoice
                  legend={heldKindLabels[kind].label}
                  choices={modeChoices}
                  value={preferences.modes[kind]}
                  disabled={offline !== undefined}
                  describedBy={offline}
                  onChange={(mode) => choose(kind, mode)}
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
        <p>
          {summaryLine(preferences.time_zone, preferences.summary_hour)}{" "}
          <Link to="/settings/profile" className={textLink}>
            Change your time zone
          </Link>
        </p>
      </Section>
    </SettingsLayout>
  );
}
