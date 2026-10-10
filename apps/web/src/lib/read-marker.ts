import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { keys } from "./keys";
import { useWrite } from "./writes";

/** How long the newest comment shown waits before it is marked read, so a burst sends one mark. */
const SETTLE_MS = 1_000;

const onVisibility = (change: () => void) => {
  document.addEventListener("visibilitychange", change);
  return () => document.removeEventListener("visibilitychange", change);
};
const pageVisible = () => document.visibilityState === "visible";

export const later = (instant: string, than: string | null | undefined) =>
  !than || Date.parse(instant) > Date.parse(than);

/** Marks the case's comments read as the reader sees them; a record's comments keep no marker. */
export function useMarkRead(
  projectId: string | undefined,
  caseId: string | undefined,
  newest: string | undefined,
  readThrough: string | null | undefined,
) {
  const visible = useSyncExternalStore(onVisibility, pageVisible, () => false);
  const mark = useWrite("mark-case-read", {
    invalidates: [
      keys.lists("cases", { project_id: projectId }),
      keys.lists("unread-cases"),
      keys.lists("assignments"),
    ],
  });
  const send = useEffectEvent((project_id: string, case_id: string, read_through: string) =>
    mark.mutate({ project_id, case_id, read_through }),
  );
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!visible || !projectId || !caseId || newest === undefined || readThrough === undefined)
      return;
    if (!later(newest, readThrough) || !later(newest, sent.current)) return;
    const timer = setTimeout(() => {
      sent.current = newest;
      send(projectId, caseId, newest);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [visible, newest, readThrough, projectId, caseId]);
}

/**
 * The first comment by someone else after the reader's marker as the feed first read it, which
 * the "New" rule stands above for the rest of the visit (Slack); none without a marker.
 */
export function firstNew(
  comments: readonly { id: string; author_actor_id: string; created_at: string; pending?: true }[],
  readerId: string,
  since: string | null | undefined,
): string | undefined {
  if (!since) return undefined;
  return comments.find(
    (c) => !c.pending && c.author_actor_id !== readerId && later(c.created_at, since),
  )?.id;
}
