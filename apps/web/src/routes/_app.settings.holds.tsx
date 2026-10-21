import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { HoldsPage } from "@/components/settings/holds";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { mayRun } from "@/lib/session";
import { openSearch } from "@/lib/settings-sections";
import { legalHoldList, memberList, projectList } from "@/lib/tables";

/** Legal holds, for records officers (wave 6, slice F; ADR 0018, section 8). */
export const Route = createFileRoute("/_app/settings/holds")({
  // `open` opens the page action's form, as the palette asks (wave 7, SET-X1).
  validateSearch: openSearch,
  loader: async ({ context: { queryClient, session } }) => {
    if (!mayRun(session, "list-legal-holds")) return;
    await Promise.all([
      queryClient.ensureQueryData(legalHoldList),
      queryClient.ensureQueryData(memberList),
      queryClient.ensureQueryData(projectList),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Legal holds">
      <RouteLoadError what="The legal holds" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Legal holds" />,
  component: HoldsPage,
});
