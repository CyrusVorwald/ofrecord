import { createFileRoute } from "@tanstack/react-router";
import { LoadError } from "@/components/error-message";
import { ConnectionsPage, connectionList } from "@/components/settings/connections";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { isMember } from "@/lib/session";

/** The MCP and OAuth clients the reader connected, each with Disconnect (ADR 0013, section 9). */
export const Route = createFileRoute("/_app/settings/connections")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!isMember(session)) return;
    await queryClient.ensureQueryData(connectionList);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Connected clients">
      <LoadError what="Your connected clients" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Connected clients" />,
  component: ConnectionsPage,
});
