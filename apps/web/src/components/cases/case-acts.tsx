import type { CaseListItem } from "@ofrecord/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { RemindDialog, type RemindItem } from "@/components/selection/remind-dialog";
import { bulkSentence, type Sorted, sortRows, type Wrote, writeEach } from "@/lib/bulk";
import { keys } from "@/lib/keys";
import { mayRun, type Session } from "@/lib/session";
import { say } from "@/lib/toasts";

// What the reader does to cases from a list, beside opening and deciding (wave 7, CL-3): follow or
// unfollow, mark read, remind, and reassign, each from a row's menu, the keys, or the palette on
// the rows selected. Follow and read are soft writes, one per case, said in one toast with Undo;
// remind is a command, previewed and sent case by case in its dialog; reassign opens the case's
// own form, where the eligible people and the confirmation are.

type Row = CaseListItem;
const numberOf = (row: Row) => row.number;
const plural = (n: number) => `${n} ${n === 1 ? "case" : "cases"}`;

/** The rows a bulk soft write changed, and those the server refused, each with its sentence. */
const settled = <O,>(sent: Wrote<Row, O>[]): Sorted<Row> => ({
  ok: sent.flatMap((s) => (s.ok ? [s.row] : [])),
  skipped: sent.flatMap((s) =>
    s.ok
      ? []
      : [
          {
            id: s.row.id,
            caseNumber: s.row.number,
            reason: `Case ${s.row.number}: ${s.error instanceof Error ? s.error.message : "It could not be changed."}`,
          },
        ],
  ),
});

/** Which rows an act applies to, each one that does not with why, in the client's own words. */
const sorted = (rows: Row[], reasonOf: (row: Row) => string | undefined): Sorted<Row> =>
  sortRows(rows, numberOf, reasonOf);

export const toFollow = (rows: Row[]) =>
  sorted(rows, (r) => (r.summary.following ? `You already follow Case ${r.number}.` : undefined));
export const toUnfollow = (rows: Row[]) =>
  sorted(rows, (r) => (r.summary.following ? undefined : `You do not follow Case ${r.number}.`));
export const toRead = (rows: Row[]) =>
  sorted(rows, (r) =>
    r.unread_comments > 0 ? undefined : `Case ${r.number} has no comments you have not read.`,
  );

/** The open requirements a reminder on a case may be about: each someone else can act on. */
export const remindable = (row: Row) =>
  row.summary.open_requirements.filter((r) => !r.no_one_able && !r.waiting_on_you);

/** Whether the reader may remind on a case: they started it, or manage assignments where it is. */
export const mayRemind = (session: Session, row: Row) =>
  row.started_by_actor_id === session.actor.id || mayRun(session, "reassign", row.project_id);

export const toRemind = (rows: Row[], session: Session) =>
  sorted(rows, (r) =>
    !mayRemind(session, r)
      ? `You did not start Case ${r.number}, so you cannot remind its people.`
      : remindable(r).length
        ? undefined
        : `Case ${r.number} waits on no one you can remind.`,
  );

/** A reminder about one requirement of a case. */
export const remindItem = (row: Row, requirement: { id: string; name: string }): RemindItem => ({
  id: `${row.id}:${requirement.id}`,
  projectId: row.project_id,
  caseId: row.id,
  caseNumber: row.number,
  title: row.title,
  requirementId: requirement.id,
  requirementName: requirement.name,
});

/**
 * The acts, and the dialog Remind opens, which the page draws once. `projectSlug` is where a case
 * opens on Reassign.
 */
export function useCaseActs(projectSlug: string): {
  follow: (rows: Row[], on: boolean) => Promise<void>;
  markRead: (rows: Row[]) => Promise<void>;
  remind: (items: RemindItem[]) => void;
  reassign: (row: Row, requirementId: string) => Promise<void>;
  dialog: ReactNode;
} {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [reminding, setReminding] = useState<RemindItem[] | null>(null);
  // The lists that show who follows and what is unread, read again once for the lot.
  const lists = [keys.lists("cases")];

  const follow = async (rows: Row[], on: boolean) => {
    const verb = on
      ? { done: "Followed", failed: "followed", op: "follow-case", undo: "unfollow-case" }
      : { done: "Unfollowed", failed: "unfollowed", op: "unfollow-case", undo: "follow-case" };
    const body = (r: Row) => ({ project_id: r.project_id, case_id: r.id });
    const sent = await writeEach(
      queryClient,
      rows,
      verb.op as "follow-case" | "unfollow-case",
      body,
      lists,
    );
    const { ok, skipped } = settled(sent);
    say(bulkSentence(verb, ok.length, skipped), {
      ...(ok.length
        ? {
            undo: async () => {
              await writeEach(
                queryClient,
                ok,
                verb.undo as "follow-case" | "unfollow-case",
                body,
                lists,
              );
            },
          }
        : {}),
    });
  };

  const markRead = async (rows: Row[]) => {
    const now = new Date().toISOString();
    const sent = await writeEach(
      queryClient,
      rows,
      "mark-case-read",
      (r) => ({ project_id: r.project_id, case_id: r.id, read_through: now }),
      lists,
    );
    const was = new Map(sent.flatMap((s) => (s.ok ? [[s.row.id, s.output.was_read_through]] : [])));
    const { ok: read, skipped } = settled(sent);
    say(
      read.length
        ? `Marked ${plural(read.length)} as read.${skipped.length ? ` ${bulkSentence({ done: "", failed: "marked" }, 0, skipped)}` : ""}`
        : bulkSentence({ done: "", failed: "marked" }, 0, skipped),
      read.length
        ? {
            undo: async () => {
              await writeEach(
                queryClient,
                read,
                "mark-case-unread",
                (r) => ({
                  project_id: r.project_id,
                  case_id: r.id,
                  read_through: was.get(r.id) ?? null,
                }),
                lists,
              );
            },
          }
        : {},
    );
  };

  const reassign = (row: Row, requirementId: string) =>
    navigate({
      to: "/projects/$projectSlug/cases/$caseId",
      params: { projectSlug, caseId: row.id },
      search: { requirement: requirementId, act: "reassign" },
    });

  return {
    follow,
    markRead,
    remind: setReminding,
    reassign,
    dialog: (
      <RemindDialog
        items={reminding ?? []}
        open={reminding !== null}
        onOpenChange={(open) => {
          if (!open) setReminding(null);
        }}
      />
    ),
  };
}
