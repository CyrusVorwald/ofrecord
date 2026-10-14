import { Button } from "@ofrecord/ui/components/button";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { apiFetch, type Output } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { keys } from "@/lib/keys";
import { useWrite } from "@/lib/writes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Connection = Output<"list-connections">["items"][number];

/** The reader's own connections: each MCP or OAuth client they signed in to here. */
export const connectionList = queryOptions({
  queryKey: keys.lists("connections"),
  queryFn: ({ signal }) => apiFetch("list-connections", {}, { signal }),
});

/**
 * Connected clients (ADR 0013, section 9, Clients): the clients the reader connected in this
 * organization, as GitHub lists a person's authorized OAuth apps, each with when it was connected
 * and last used, and Disconnect, confirmed in place, which ends its tokens at once. An
 * administrator's list of allowed clients is the organization's, apart from this.
 */
export function ConnectionsPage() {
  const connections = useSuspenseQuery(connectionList).data.items;
  return (
    <SettingsLayout section="Connected clients">
      {connections.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No connected clients. When you connect an MCP client such as Claude Code, it shows here.
        </p>
      ) : (
        <ListGroup name="Connected clients" layout="plain">
          {connections.map((c) => (
            <ConnectionRow key={c.oauth_client_id} connection={c} />
          ))}
        </ListGroup>
      )}
      <p className="text-sm text-pretty text-muted-foreground">
        A connected client acts as you. Anything sensitive it does waits as a draft for you to send.
      </p>
    </SettingsLayout>
  );
}

function ConnectionRow({ connection }: { connection: Connection }) {
  const offline = useOfflineReason();
  const [confirming, setConfirming] = useState(false);
  const disconnect = useWrite("disconnect-connection", {
    invalidates: [keys.lists("connections")],
  });
  const access = connection.scope.includes("write") ? "Reads and drafts" : "Reads only";
  return (
    <ListRow layout="plain" render={<li />} className="flex-col items-start gap-2">
      <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 flex-1">
          <span className="font-medium">{connection.name}</span>
          <span className="block text-sm text-muted-foreground">
            {access} · Connected {formatDate(connection.connected_at)} · Last used{" "}
            {formatDate(connection.last_used_at)}
          </span>
        </span>
        {!confirming && (
          <Button
            variant="ghost"
            size="xs"
            touch
            aria-label={`Disconnect ${connection.name}`}
            aria-describedby={offline}
            className="text-muted-foreground"
            onClick={() => setConfirming(true)}
          >
            Disconnect
          </Button>
        )}
      </div>
      {confirming && (
        <InlineConfirm
          text={`Disconnect ${connection.name}. It stops acting as you at once.`}
          action="Disconnect"
          pending={disconnect.isPending}
          error={disconnect.error}
          describedBy={offline}
          onConfirm={() => disconnect.mutate({ oauth_client_id: connection.oauth_client_id })}
          onCancel={() => setConfirming(false)}
        />
      )}
    </ListRow>
  );
}
