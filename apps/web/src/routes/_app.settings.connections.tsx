import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { ConnectionsPage, connectionList } from "@/components/settings/connections";
import { oauthClientList, permissionRules } from "@/components/settings/permissions";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { administersOrganization, isMember } from "@/lib/session";

/**
 * The MCP and OAuth clients the reader connected, each with Disconnect, what clients may do as
 * them, and, for an administrator, the allowed clients (ADR 0013, section 9).
 */
export const Route = createFileRoute("/_app/settings/connections")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!isMember(session)) return;
    await Promise.all([
      queryClient.ensureQueryData(connectionList),
      queryClient.ensureQueryData(permissionRules),
      ...(administersOrganization(session) ? [queryClient.ensureQueryData(oauthClientList)] : []),
    ]);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Connected clients">
      <RouteLoadError what="Your connected clients" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Connected clients" />,
  component: ConnectionsPage,
});
