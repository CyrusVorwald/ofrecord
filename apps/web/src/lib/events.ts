import type { QueryClient } from "@tanstack/react-query";
import { keys } from "./keys";

/**
 * One server-sent event stream per tab. Every message is JSON naming what changed; the client
 * invalidates the affected queries. After a reconnect everything is invalidated once, since events
 * may have been missed. Messages carry no `event:` name so a single listener receives them all.
 */
export interface ServerEvent {
  type: string;
  subject_id?: string;
  case_id?: string;
  occurred_at?: string;
}

export function subscribeToEvents(
  queryClient: QueryClient,
  url = "/api/v1/events/stream",
): () => void {
  if (typeof EventSource === "undefined") return () => {};
  const source = new EventSource(url, { withCredentials: true });
  let connectedBefore = false;

  source.onopen = () => {
    if (connectedBefore) void queryClient.invalidateQueries();
    connectedBefore = true;
  };

  source.onmessage = (message) => {
    let event: ServerEvent;
    try {
      event = JSON.parse(message.data) as ServerEvent;
    } catch {
      return;
    }
    if (event.type === "heartbeat") return;
    if (event.case_id) void queryClient.invalidateQueries({ queryKey: keys.case(event.case_id) });
    if (event.type.startsWith("case."))
      void queryClient.invalidateQueries({ queryKey: keys.cases() });
    if (event.type.startsWith("assignment."))
      void queryClient.invalidateQueries({ queryKey: keys.assignments() });
  };

  return () => source.close();
}
