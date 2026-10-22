import { createFileRoute } from "@tanstack/react-router";
import { RouteLoadError } from "@/components/error-message";
import { SettingsLayout, SettingsLoading } from "@/components/settings/settings-layout";
import { SignInPage } from "@/components/settings/sign-in";
import { mayRun } from "@/lib/session";
import { signInSettings } from "@/lib/tables";

/** How people sign in, from the deployment profile, read only (wave 7, SA-14). */
export const Route = createFileRoute("/_app/settings/sign-in")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!mayRun(session, "get-sign-in-settings")) return;
    await queryClient.ensureQueryData(signInSettings);
  },
  errorComponent: ({ error }) => (
    <SettingsLayout section="Sign-in">
      <RouteLoadError what="How people sign in" error={error} className="p-0 md:p-0" />
    </SettingsLayout>
  ),
  pendingComponent: () => <SettingsLoading section="Sign-in" />,
  component: SignInPage,
});
