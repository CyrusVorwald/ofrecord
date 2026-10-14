import { Button } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { chatIdentitiesOptions } from "@/lib/notifications";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

type Identity = Output<"list-chat-identities">["items"][number];

/** How the account came to be the reader's, in their words. */
const basisLine = (identity: Identity) =>
  identity.basis === "entra_same_tenant"
    ? "Yours through your organization's Microsoft sign-in."
    : `Connected on ${formatDate(identity.created_at)}.`;

/**
 * Microsoft Teams (docs/client-architecture.md, Settings; ADR 0014): what approval cards in Teams
 * do, and the reader's Teams accounts they reach, each with Disconnect, as Linear lists a
 * connected Slack account in its notification settings. An account the organization's Microsoft
 * sign-in made the reader's has no Disconnect, since the next sign-in would make it theirs again.
 * Nothing shows where the deployment does not use Teams. A disconnect shows once the server
 * answers.
 */
export function TeamsSection() {
  const { teams, items } = useSuspenseQuery(chatIdentitiesOptions).data;
  const disconnect = useWrite("disconnect-chat-identity", { invalidates: [keys.chatIdentities()] });
  const [failed, setFailed] = useState<Error>();
  const offline = useOfflineReason();
  if (!teams) return null;
  return (
    <Section title="Microsoft Teams">
      <p className="text-muted-foreground">
        Approvals that need you also come to Teams, where you can approve. Return, reject, and
        anything that needs a reason open here.
      </p>
      {items.length ? (
        <ul aria-label="Teams accounts" className="flex flex-col divide-y rounded-lg border">
          {items.map((identity) => (
            <li
              key={identity.id}
              className="flex flex-col gap-2 p-3 md:flex-row md:items-center md:justify-between"
            >
              <div className="flex min-w-0 flex-col">
                <span className="font-medium">{identity.display_name ?? "Teams account"}</span>
                <span className="text-muted-foreground">{basisLine(identity)}</span>
              </div>
              {identity.basis === "connected" && (
                <Button
                  variant="outline"
                  touch
                  aria-describedby={offline}
                  aria-disabled={offline !== undefined || disconnect.isPending || undefined}
                  onClick={() => {
                    if (offline !== undefined || disconnect.isPending) return;
                    setFailed(undefined);
                    disconnect.mutate(
                      { chat_identity_id: identity.id },
                      { onError: (error) => setFailed(error) },
                    );
                  }}
                >
                  Disconnect
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No Teams account is connected. In Teams, add the OfRecord app and choose Connect.</p>
      )}
      {failed && <ErrorMessage error={failed} />}
    </Section>
  );
}
