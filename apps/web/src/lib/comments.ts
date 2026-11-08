import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { focusShown } from "./focus";
import { useStoredRows } from "./replica";
import { mayRun, useSession } from "./session";
import { scopeOf } from "./store";
import { type Comment, type CommentSubject, commentList, projectList, readerList } from "./tables";

/** The new comment's field, at the end of the History feed. */
export const COMPOSER = "comment-composer";

const none: Comment[] = [];

/**
 * A subject's comments, a case's or a record's, as of an instant when given: the read, and its rows
 * as the store holds them now, so one posted, changed, deleted, or resolved elsewhere shows at
 * once; empty until read. A read as of an instant is the past, which no delta changes.
 */
export function useComments(subject: CommentSubject, asOf?: string) {
  const query = useQuery(commentList(subject, asOf));
  const { rows } = useStoredRows("comment", query.data?.items ?? none, {
    scope: scopeOf("comment", subject),
    past: asOf !== undefined,
  });
  return { rows, query };
}

/**
 * Whether the reader may comment in the Project, or for an organization's record, across the
 * organization: with `project.write`, in an open Project.
 */
export function useMayComment(projectId: string | undefined): boolean {
  const archived = useQuery({
    ...projectList,
    select: (page) => page.items.find((p) => p.id === projectId)?.archived_at,
  }).data;
  return mayRun(useSession(), "create-comment", projectId) && !archived;
}

/**
 * Whom a comment on a case may mention, less the reader: read once a field of the case takes
 * focus, since it is needed only while someone types. A record's comments mention no one.
 */
export function useMentionable(subject: CommentSubject, projectId: string | undefined) {
  const [wanted, setWanted] = useState(false);
  const { actor } = useSession();
  const caseId = "case_id" in subject ? subject.case_id : "";
  const people = useQuery({
    ...readerList(projectId ?? "", caseId),
    enabled: wanted && caseId !== "",
    select: (page) => page.items.filter((p) => p.actor_id !== actor.id),
  }).data;
  return { people, want: () => setWanted(true) };
}

let focusPending = false;

/** Puts focus in the new comment's field, now if it is shown, else as soon as its editor is. */
export function focusComposer() {
  const field = document.getElementById(COMPOSER);
  focusPending = !field;
  focusShown(field);
}

/** Whether the field was asked for focus before it was shown; the asking is then spent. */
export function composerFocusWanted(): boolean {
  const was = focusPending;
  focusPending = false;
  return was;
}
