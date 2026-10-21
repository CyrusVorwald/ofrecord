import { createFileRoute } from "@tanstack/react-router";
import { SettingsLoading } from "@/components/settings/settings-layout";
import { WebhooksPage } from "@/components/settings/webhooks";
import { isMember } from "@/lib/session";
import { openSearch } from "@/lib/settings-sections";
import { webhookList } from "@/lib/tables";

/** The reader's webhooks, every one for an administrator, and adding one (ADR 0014). */
export const Route = createFileRoute("/_app/settings/webhooks/")({
  // `open` opens the page action's form, as the palette asks (wave 7, SET-X1).
  validateSearch: openSearch,
  loader: async ({ context: { queryClient, session } }) => {
    if (!isMember(session)) return;
    await queryClient.ensureQueryData(webhookList);
  },
  pendingComponent: () => <SettingsLoading section="Webhooks" />,
  component: WebhooksPage,
});
