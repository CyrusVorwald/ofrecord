import { Button, buttonVariants } from "@ofrecord/ui/components/button";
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
type Platform = Identity["platform"];

const names: Record<Platform, string> = { teams: "Microsoft Teams", slack: "Slack" };
const short: Record<Platform, string> = { teams: "Teams", slack: "Slack" };

/** Where Sign in with Slack starts, on the API process; the return comes back to this page. */
const CONNECT_SLACK = "/chat/slack/connect";

/** How the account came to be the reader's, in their words. */
const basisLine = (identity: Identity) =>
  identity.basis === "entra_same_tenant"
    ? "Yours through your organization's Microsoft sign-in."
    : `Connected on ${formatDate(identity.created_at)}.`;

/** What cards in the platform do, and where the rest of a decision happens. */
const CARDS = "you can approve. Return, reject, and anything that needs a reason open here.";

/**
 * A chat platform's section of the notification settings (docs/client-architecture.md, Settings;
 * ADR 0014): what approval cards there do, and the reader's accounts they reach, each with
 * Disconnect, as Linear lists a connected Slack account in its notification settings. An account
 * the organization's Microsoft sign-in made the reader's has no Disconnect, since the next sign-in
 * would make it theirs again. Slack is connected from here, by Sign in with Slack, as Linear and
 * Brex connect it; Teams from the app's own Connect card. Where OfRecord opens as a tab in Teams
 * (a boundary Teams cannot reach), the section says so instead. Nothing shows where the deployment
 * or the organization does not use the platform. A disconnect shows once the server answers.
 */
export function ChatAccountsSection({ platform }: { platform: Platform }) {
  const chat = useSuspenseQuery(chatIdentitiesOptions).data;
  const items = chat.items.filter((i) => i.platform === platform);
  const tab = platform === "teams" && chat.teams_tab;
  if (!(chat[platform] || tab || items.length)) return null;
  return (
    <Section title={names[platform]}>
      {tab ? (
        <p className="text-muted-foreground">
          Teams cannot reach this deployment, so approvals open in OfRecord inside Teams. Notices
          that need you come to Teams' activity feed.
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            Approvals that need you also come to {short[platform]}, where {CARDS}
          </p>
          <Accounts platform={platform} items={items} />
        </>
      )}
    </Section>
  );
}

function Accounts({ platform, items }: { platform: Platform; items: Identity[] }) {
  const disconnect = useWrite("disconnect-chat-identity", { invalidates: [keys.chatIdentities()] });
  const [failed, setFailed] = useState<Error>();
  const offline = useOfflineReason();
  return (
    <>
      {items.length ? (
        <ul
          aria-label={`${short[platform]} accounts`}
          className="flex flex-col divide-y rounded-lg border"
        >
          {items.map((identity) => (
            <li
              key={identity.id}
              className="flex flex-col gap-2 p-3 md:flex-row md:items-center md:justify-between"
            >
              <div className="flex min-w-0 flex-col">
                <span className="font-medium">
                  {identity.display_name ?? `${short[platform]} account`}
                </span>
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
      ) : platform === "slack" ? (
        <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
          <p>No Slack account is connected.</p>
          {/* A full page to Slack and back, never a fetch: Slack's sign-in is its own page. */}
          <a href={CONNECT_SLACK} className={buttonVariants({ touch: true })}>
            Connect Slack
          </a>
        </div>
      ) : (
        <p>No Teams account is connected. In Teams, add the OfRecord app and choose Connect.</p>
      )}
      {failed && <ErrorMessage error={failed} />}
    </>
  );
}
