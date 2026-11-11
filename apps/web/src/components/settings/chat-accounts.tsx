import { chatPlatformLongNames, chatPlatformNames } from "@ofrecord/schemas/lists";
import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { Section } from "@/components/section";
import type { Output } from "@/lib/api";
import { metaOptions } from "@/lib/assistant";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { chatIdentitiesOptions, type SlackSignInReturn } from "@/lib/notifications";
import { useWrite } from "@/lib/writes";
import { useOfflineReason } from "./settings-layout";

type Identity = Output<"list-chat-identities">["items"][number];
type Platform = Identity["platform"];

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
 * A chat platform's section of the notification settings (docs/client/settings.md, Settings;
 * ADR 0014): what approval cards there do, and the reader's accounts they reach, each with
 * Disconnect, as Linear lists a connected Slack account in its notification settings. An account
 * the organization's Microsoft sign-in made the reader's has no Disconnect, since the next sign-in
 * would make it theirs again. Slack is connected from here, by Sign in with Slack, as Linear and
 * Brex connect it; Teams from the app's own Connect card. Where OfRecord opens as a tab in Teams
 * (a boundary Teams cannot reach), the section says so instead. Nothing shows where the deployment
 * or the organization does not use the platform. A disconnect shows once the server answers.
 */
/** What Sign in with Slack's return said, by the address it came back to (SA-12). */
const returnWords: Record<SlackSignInReturn, string> = {
  connected: "Your Slack account is connected.",
  cancelled: "Connecting Slack was cancelled. Nothing changed.",
  expired: "You were signed out before Slack sent you back. Nothing changed.",
};

export function ChatAccountsSection({
  platform,
  returned,
}: {
  platform: Platform;
  returned?: SlackSignInReturn | undefined;
}) {
  const chat = useSuspenseQuery(chatIdentitiesOptions).data;
  const items = chat.items.filter((i) => i.platform === platform);
  const tab = platform === "teams" && chat.teams_tab;
  if (!(chat[platform] || tab || items.length)) return null;
  const said = returned && returnWords[returned];
  return (
    <Section id={platform} title={chatPlatformLongNames[platform]}>
      {said && (
        <p role="status" className="text-sm">
          {said}
        </p>
      )}
      {tab ? (
        <p className="text-muted-foreground">
          Teams cannot reach this deployment, so approvals open in OfRecord inside Teams. Notices
          that need you come to Teams' activity feed.
        </p>
      ) : (
        <>
          <p className="text-muted-foreground">
            Approvals that need you also come to {chatPlatformNames[platform]}, where {CARDS}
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
          aria-label={`${chatPlatformNames[platform]} accounts`}
          className="flex flex-col divide-y rounded-lg border"
        >
          {items.map((identity) => (
            <li
              key={identity.id}
              className="flex flex-col gap-2 p-3 md:flex-row md:items-center md:justify-between"
            >
              <div className="flex min-w-0 flex-col">
                <span className="font-medium">
                  {identity.display_name ?? `${chatPlatformNames[platform]} account`}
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
        <TeamsNone />
      )}
      {failed && <ErrorMessage error={failed} />}
    </>
  );
}

/**
 * No Teams account yet: connecting starts in Teams, so the line links to the deployment's own app
 * there, as its app package names it (wave 7, SA-5), where the deployment has one.
 */
function TeamsNone() {
  const url = useQuery({ ...metaOptions(), select: (m) => m.features.teams_app_url }).data;
  return (
    <p>
      No Teams account is connected. In Teams,{" "}
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-4">
          add the OfRecord app
        </a>
      ) : (
        "add the OfRecord app"
      )}{" "}
      and choose Connect.
    </p>
  );
}
