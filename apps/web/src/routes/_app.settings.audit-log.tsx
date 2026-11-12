import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { AuditLogPage } from "@/components/settings/audit-log";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { validateAuditSearch } from "@/lib/audit-log";
import { mayRun } from "@/lib/session";
import { oauthClientList } from "@/lib/settings";
import { actorDirectory, memberList } from "@/lib/tables";

/** Who did what across the organization, for auditors (wave 7, SA-3). */
export const Route = createFileRoute("/_app/settings/audit-log")({
  // The search and filters, so Back undoes them; `open` asks to export, as the palette does.
  validateSearch: validateAuditSearch,
  loader: async ({ context: { queryClient, session } }) => {
    if (!mayRun(session, "list-audit-events")) return;
    await Promise.all([
      queryClient.ensureQueryData(memberList),
      queryClient.ensureQueryData(actorDirectory),
      // The How column names a connected client by its name on the list, never its slug first.
      queryClient.ensureQueryData(oauthClientList),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Audit log">
      <RouteLoadError what="The audit log" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Audit log" />,
  component: AuditLogPage,
});
