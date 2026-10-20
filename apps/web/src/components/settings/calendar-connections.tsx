import { Button } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActionsMenu } from "@/components/actions-menu";
import { ErrorMessage } from "@/components/error-message";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { apiFetch, type Output } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { calendarConnections } from "@/lib/meetings";
import { useWrite } from "@/lib/writes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Connection = Output<"list-calendar-connections">["items"][number];

const providerNames: Record<Connection["provider"], string> = {
  microsoft: "Outlook calendar",
  google: "Google Calendar",
};

/** What the provider's return said, by the address it came back to. */
const returnWords: Record<string, string> = {
  connected: "Your calendar is connected.",
  expired: "That calendar sign-in has expired or is not yours. Choose Connect again.",
};

/**
 * Your calendar (ADR 0018, section 9; docs/client-architecture.md, Settings for meetings): connect
 * or disconnect your own calendar, read only, so a case can offer the meeting coming up about it.
 * OfRecord reads only the events you link to a case and keeps none of the rest.
 */
export function CalendarConnectionsPage({ returned }: { returned?: string | undefined }) {
  const { allowed, items } = useSuspenseQuery(calendarConnections()).data;
  return (
    <SettingsLayout section="Calendar">
      <p className="text-sm text-pretty text-muted-foreground">
        Read only. A case offers your meetings of the next two weeks about it, and nothing else is
        kept.
      </p>
      {returned && returnWords[returned] && (
        <p role="status" className="text-sm">
          {returnWords[returned]}
        </p>
      )}
      {!allowed ? (
        <p className="py-3 text-sm text-muted-foreground">
          Your organization does not let people connect a calendar. An administrator can turn it on
          in Settings, Organization.
        </p>
      ) : items.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">
          This deployment offers no calendar to connect.
        </p>
      ) : (
        <ListGroup name="Calendars" layout="plain">
          {items.map((c) => (
            <CalendarRow key={c.provider} connection={c} />
          ))}
        </ListGroup>
      )}
    </SettingsLayout>
  );
}

function CalendarRow({ connection }: { connection: Connection }) {
  const offline = useOfflineReason();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const disconnect = useWrite("disconnect-calendar", { invalidates: [keys.calendarConnections()] });
  const name = providerNames[connection.provider];
  const connect = async () => {
    setError(null);
    try {
      const { authorize_url } = await apiFetch("connect-calendar", {
        provider: connection.provider,
      });
      window.location.assign(authorize_url);
    } catch (e) {
      setError(e as Error);
    }
  };
  return (
    <ListRow layout="plain" render={<li />} className="group/row flex-col items-stretch gap-2">
      <div className="flex w-full items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="font-medium">{name}</span>
          <span className="block text-sm text-muted-foreground">
            {connection.account
              ? `${connection.account} · Connected ${formatDate(connection.connected_at ?? "")}`
              : "Not connected"}
          </span>
        </span>
        {connection.account
          ? !confirming && (
              <ActionsMenu
                label={`Actions for ${name}`}
                onRow
                actions={[
                  {
                    label: "Disconnect",
                    run: () => setConfirming(true),
                    opens: true,
                    destructive: true,
                  },
                ]}
              />
            )
          : connection.available && (
              <Button
                size="sm"
                variant="outline"
                touch
                disabled={offline !== undefined}
                onClick={() => void connect()}
              >
                Connect
              </Button>
            )}
      </div>
      {confirming && (
        <InlineConfirm
          text={`Disconnect your ${name}. OfRecord forgets its access at once.`}
          action="Disconnect"
          pending={disconnect.isPending}
          error={disconnect.error}
          describedBy={offline}
          onConfirm={() =>
            disconnect.mutate(
              { provider: connection.provider },
              { onSuccess: () => setConfirming(false) },
            )
          }
          onCancel={() => setConfirming(false)}
        />
      )}
      {error && <ErrorMessage error={error} />}
    </ListRow>
  );
}
