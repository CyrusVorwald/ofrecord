import { createFileRoute, redirect } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { CalendarConnectionsPage } from "@/components/settings/calendar-connections";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { metaOptions } from "@/lib/assistant";
import { calendarConnections } from "@/lib/meetings";
import { optionalString } from "@/lib/search-params";
import { isMember } from "@/lib/session";
import { closedNow } from "@/lib/settings-sections";

/**
 * The reader's own calendars, read only (ADR 0018, section 9); a provider's return lands here with
 * `calendar` saying how it went.
 */
export const Route = createFileRoute("/_app/settings/calendar")({
  validateSearch: (search: Record<string, unknown>): { calendar?: string } =>
    optionalString(search, "calendar"),
  // While OfRecord's own meetings are paused, the address goes to Settings, as nothing lists it;
  // a description that cannot be read leaves the page to open (`closedNow`).
  beforeLoad: async ({ context: { queryClient } }) => {
    const native = async () =>
      (await queryClient.ensureQueryData(metaOptions())).features.native_meetings === true;
    if (await closedNow("Calendar", native)) throw redirect({ to: "/settings", replace: true });
  },
  loader: async ({ context: { queryClient, session } }) => {
    if (isMember(session)) await queryClient.ensureQueryData(calendarConnections());
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Calendar">
      <RouteLoadError what="Your calendars" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Calendar" />,
  component: function CalendarRoute() {
    return <CalendarConnectionsPage returned={Route.useSearch().calendar} />;
  },
});
