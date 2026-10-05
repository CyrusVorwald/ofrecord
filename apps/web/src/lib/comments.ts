import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { focusShown } from "./focus";
import { mayRun, useSession } from "./session";
import { projectList, readerList } from "./tables";

/** The new comment's field, at the end of the History feed. */
export const COMPOSER = "comment-composer";

/** Whether the reader may comment on the Project's cases: with `project.write`, in an open Project. */
export function useMayComment(projectId: string): boolean {
  const archived = useQuery({
    ...projectList,
    select: (page) => page.items.find((p) => p.id === projectId)?.archived_at,
  }).data;
  return mayRun(useSession(), "create-comment", projectId) && !archived;
}

/**
 * Whom a comment on the case may mention, less the reader: read once a field of the case takes
 * focus, and kept a minute, since it is needed only while someone types.
 */
export function useMentionable(projectId: string, caseId: string) {
  const [wanted, setWanted] = useState(false);
  const { actor } = useSession();
  const people = useQuery({
    ...readerList(projectId, caseId),
    enabled: wanted,
    staleTime: 60_000,
    select: (page) => page.items.filter((p) => p.actor_id !== actor.id),
  }).data;
  return { people, want: () => setWanted(true) };
}

let wanted = false;

/** Puts focus in the new comment's field, now if it is shown, else as soon as its editor is. */
export function focusComposer() {
  const field = document.getElementById(COMPOSER);
  wanted = !field;
  focusShown(field);
}

/** Whether the field was asked for focus before it was shown; the asking is then spent. */
export function composerFocusWanted(): boolean {
  const was = wanted;
  wanted = false;
  return was;
}
