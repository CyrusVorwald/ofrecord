import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { replicaOf } from "./replica";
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

/**
 * Marks the case's comments read as the reader sees them; a record's comments keep no marker.
 * `seen` holds the mark back where the comments may be off screen, as in the Inbox's pane, until
 * they are in view with the reader there (`useSeenIdle`).
 */
export function useMarkRead(
  projectId: string | undefined,
  caseId: string | undefined,
  newest: string | undefined,
  readThrough: string | null | undefined,
  seen = true,
) {
  const visible = useSyncExternalStore(onVisibility, pageVisible, () => false);
  const { store } = replicaOf(useQueryClient());
  // The server sends no row for a marker, so the case's row in the store takes the change itself.
  const mark = useWrite("mark-case-read", {
    invalidates: [],
    onSuccess: (_output, { case_id }) => store.markRead(case_id),
  });
  const send = useEffectEvent((project_id: string, case_id: string, read_through: string) =>
    mark.mutate({ project_id, case_id, read_through }),
  );
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!visible || !seen || !projectId || !caseId || newest === undefined) return;
    if (readThrough === undefined) return;
    if (!later(newest, readThrough) || !later(newest, sent.current)) return;
    const timer = setTimeout(() => {
      sent.current = newest;
      send(projectId, caseId, newest);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [visible, seen, newest, readThrough, projectId, caseId]);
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

/** How long the pointer rests before what is in view counts as seen, as Linear's inbox waits. */
const IDLE_MS = 1_000;

/**
 * Whether `element` is in view, the window has focus, and the pointer has rested a second: when
 * comments shown beside a list count as read, as Linear's inbox reads a comment.
 */
export function useSeenIdle(element: HTMLElement | null): boolean {
  const [inView, setInView] = useState(false);
  const [focused, setFocused] = useState(
    () => typeof document !== "undefined" && document.hasFocus(),
  );
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setInView(!!entry?.isIntersecting));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  useEffect(() => {
    let timer = setTimeout(() => setIdle(true), IDLE_MS);
    const moved = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), IDLE_MS);
    };
    const focus = () => setFocused(true);
    const blur = () => setFocused(false);
    window.addEventListener("pointermove", moved, { passive: true });
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", moved);
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
    };
  }, []);
  return inView && focused && idle;
}
