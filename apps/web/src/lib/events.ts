import type { QueryClient } from "@tanstack/react-query";

/** Server-sent events name what changed; the client invalidates the affected queries and refetches. */
export interface ServerEvent {
  type: string;
  subjectId: string;
  caseId?: string;
}

export function subscribeToEvents(
  queryClient: QueryClient,
  url = "/api/v1/events/stream",
): () => void {
  if (typeof EventSource === "undefined") return () => {};
  const source = new EventSource(url);
  source.onmessage = (message) => {
    const event = JSON.parse(message.data) as ServerEvent;
    if (event.caseId) void queryClient.invalidateQueries({ queryKey: ["case", event.caseId] });
    if (event.type.startsWith("case.")) void queryClient.invalidateQueries({ queryKey: ["cases"] });
    if (event.type.startsWith("assignment."))
      void queryClient.invalidateQueries({ queryKey: ["assignments"] });
  };
  return () => source.close();
}
