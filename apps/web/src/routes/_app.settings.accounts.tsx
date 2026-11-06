import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { ConnectedAccountsPage } from "@/components/settings/connected-accounts";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { optionalString } from "@/lib/search-params";
import { isMember } from "@/lib/session";
import { contextAccounts } from "@/lib/settings";

/**
 * The reader's own connected accounts, searched and read as them (ADR 0014, section 7); a
 * provider's return lands here with `account` saying how it went.
 */
export const Route = createFileRoute("/_app/settings/accounts")({
  validateSearch: (search: Record<string, unknown>): { account?: string } =>
    optionalString(search, "account"),
  loader: async ({ context: { queryClient, session } }) => {
    if (isMember(session)) await queryClient.ensureQueryData(contextAccounts());
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Connected accounts">
      <RouteLoadError what="Your connected accounts" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Connected accounts" />,
  component: function AccountsRoute() {
    return <ConnectedAccountsPage returned={Route.useSearch().account} />;
  },
});
