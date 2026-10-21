import { buttonVariants } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { NotHere } from "@/components/empty-states";
import { ListGroup } from "@/components/list-rows";
import { apiFetch, type Output } from "@/lib/api";
import { keys } from "@/lib/keys";
import { calendarConnections, useNativeMeetings } from "@/lib/meetings";
import { useWrite } from "@/lib/writes";
import { AccountRow } from "./account-row";
import { SettingsLayout } from "./settings-layout";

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
  // Meetings paused, no calendar is read: the page says so, never pointing at a hidden switch.
  if (!useNativeMeetings()) return <CalendarsPaused />;
  return <CalendarConnections returned={returned} />;
}

/** The page by its address while this deployment pauses meetings (wave 7, SA-8). */
function CalendarsPaused() {
  return (
    <SettingsLayout section="Calendar">
      <NotHere
        title="Calendars are not used here"
        description="Meetings are paused in this deployment, so no calendar is read."
        level={2}
        action={
          <Link
            to="/settings/notifications"
            className={buttonVariants({ variant: "outline", touch: true })}
          >
            Back to notifications
          </Link>
        }
      />
    </SettingsLayout>
  );
}

function CalendarConnections({ returned }: { returned?: string | undefined }) {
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
  const disconnect = useWrite("disconnect-calendar", { invalidates: [keys.calendarConnections()] });
  return (
    <AccountRow
      name={providerNames[connection.provider]}
      account={connection.account}
      connectedAt={connection.connected_at}
      available={connection.available}
      authorizeUrl={async () =>
        (await apiFetch("connect-calendar", { provider: connection.provider })).authorize_url
      }
      disconnect={{
        run: (done) => disconnect.mutate({ provider: connection.provider }, { onSuccess: done }),
        pending: disconnect.isPending,
        error: disconnect.error,
      }}
    />
  );
}
