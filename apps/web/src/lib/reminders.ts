import { queryOptions, useQuery } from "@tanstack/react-query";
import { bind } from "./actions";
import { apiFetch } from "./api";
import { formatSnooze } from "./inbox";
import { keys } from "./keys";
import { type Send, useUndoableWrite } from "./writes";

// "Remind me" about a case (wave 7, IW-7), as Linear's ⇧H: the reader's own reminder, one per case,
// which lands in their Inbox at its time. A soft write of their own; Undo puts back the time it had.

/** The reader's reminders still to come (`list-my-reminders`), few, read once for every page. */
const myRemindersQuery = queryOptions({
  queryKey: keys.lists("my-reminders"),
  queryFn: ({ signal }) => apiFetch("list-my-reminders", {}, { signal }),
  staleTime: 60_000,
});

/** When the reader's reminder about the case comes; undefined when they set none. */
export function useReminderOf(caseId: string): string | undefined {
  return useQuery(myRemindersQuery).data?.items.find((r) => r.case_id === caseId)?.remind_at;
}

/** "Reminder set for Tue 23 Oct, 09:00", the toast's and the chip's words. */
export const reminderWords = (at: string, now = new Date()) => formatSnooze(new Date(at), now);

const invalidates = [keys.lists("my-reminders")];

/** A case the reader may set a reminder about, by its Project and its id. */
export interface CaseRef {
  projectId: string;
  caseId: string;
}
const bodyOf = (where: CaseRef) => ({ project_id: where.projectId, case_id: where.caseId });

/** The key that sets a reminder, ⇧H, as Linear's "Remind me". */
export const REMIND_KEY = bind("H", { shift: true });

/**
 * Sets and removes the reader's reminder about a case, each said in a toast with Undo, which puts
 * back the time it had, or removes one it set.
 */
export function useRemindMe() {
  const back = (where: CaseRef, previous: string | null) => (send: Send) =>
    previous
      ? send("remind-me", { ...bodyOf(where), at: previous })
      : send("cancel-reminder", bodyOf(where));
  const whereOf = (output: { project_id: string; case_id: string }): CaseRef => ({
    projectId: output.project_id,
    caseId: output.case_id,
  });
  const set = useUndoableWrite("remind-me", {
    invalidates,
    undo: (_input, output) => ({
      title: `Reminder set for ${reminderWords(output.remind_at ?? "")}`,
      revert: back(whereOf(output), output.previous),
    }),
  });
  const cancel = useUndoableWrite("cancel-reminder", {
    invalidates,
    undo: (_input, output) =>
      output.previous
        ? { title: "Reminder removed", revert: back(whereOf(output), output.previous) }
        : undefined,
  });
  return {
    set: (where: CaseRef, until: Date) => set.mutate({ ...bodyOf(where), at: until.toISOString() }),
    cancel: (where: CaseRef) => cancel.mutate(bodyOf(where)),
  };
}
