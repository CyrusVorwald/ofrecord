import { createFileRoute } from "@tanstack/react-router";
import { SettingsLoading } from "@/components/settings/settings-layout";
import { WebhooksPage } from "@/components/settings/webhooks";
import { isMember } from "@/lib/session";
import { webhookList } from "@/lib/tables";

/** The reader's webhooks, every one for an administrator, and adding one (ADR 0014). */
export const Route = createFileRoute("/_app/settings/webhooks/")({
  loader: async ({ context: { queryClient, session } }) => {
    if (!isMember(session)) return;
    await queryClient.ensureQueryData(webhookList);
  },
  pendingComponent: () => <SettingsLoading section="Webhooks" />,
  component: WebhooksPage,
});
