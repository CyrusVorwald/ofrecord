import { createFileRoute } from "@tanstack/react-router";
import { SettingsLoading } from "@/components/settings/settings-layout";
import { WebhookPage } from "@/components/settings/webhooks";
import { isMember } from "@/lib/session";
import { deliveryList, webhookList } from "@/lib/tables";

/** One webhook, with its delivery log (ADR 0014). */
export const Route = createFileRoute("/_app/settings/webhooks/$webhookId")({
  loader: async ({ context: { queryClient, session }, params }) => {
    if (!isMember(session)) return;
    const hooks = await queryClient.ensureQueryData(webhookList);
    if (hooks.items.some((w) => w.id === params.webhookId))
      await queryClient.ensureQueryData(deliveryList(params.webhookId));
  },
  pendingComponent: () => <SettingsLoading section="Webhooks" />,
  component: function Page() {
    return <WebhookPage webhookId={Route.useParams().webhookId} />;
  },
});
