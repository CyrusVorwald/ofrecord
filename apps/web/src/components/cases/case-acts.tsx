import type { CaseListItem } from "@ofrecord/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { RemindDialog, type RemindItem } from "@/components/selection/remind-dialog";
import { bulkSentence, type Sorted, sortRows, type Wrote, writeEach } from "@/lib/bulk";
import { counted } from "@/lib/format";
import { keys } from "@/lib/keys";
import { mayRun, type Session } from "@/lib/session";
import { say, unsay } from "@/lib/toasts";
import { type StoreEdits, scopes } from "@/lib/writes";

// What the reader does to cases from a list, beside opening and deciding (wave 7, CL-3): follow or
// unfollow, mark read, remind, and reassign, each from a row's menu, the keys, or the palette on
// the rows selected. Follow and read are soft writes, one per case, said in one toast with Undo;
// remind is a command, previewed and sent case by case in its dialog; reassign opens the case's
// own form, where the eligible people and the confirmation are.

type Row = CaseListItem;
const numberOf = (row: Row) => row.number;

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

/** "3 cases", or "2 of 3 cases" once some were refused. */
const countWords = (n: number, of?: number) =>
  of === undefined ? counted(n, "case") : `${n} of ${counted(of, "case")}`;

/** The refusals of a bulk write, said in the bulk sentence by case (principle 4). */
const refusals = (skipped: Sorted<Row>["skipped"], failed: string) =>
  bulkSentence({ done: "", failed }, 0, skipped);

/**
 * Says a bulk soft write at the press, its rows already painted (RL-2), and, once every row has
 * answered, only what it did (review S3): with none refused, the toast stands; with some, it
 * becomes "Followed 2 of 3 cases." and why the rest could not be; with all, only why. Its Undo puts
 * back the rows that went through and, when some of those are refused, says which and is not
 * called done (K-2). Nothing here waits: the acts stay usable while the answers come (S4).
 */
function sayBulk<O>({
  rows,
  title,
  failed,
  sending,
  undo,
}: {
  rows: Row[];
  title: (counted: string) => string;
  failed: string;
  sending: Promise<Wrote<Row, O>[]>;
  undo: (ok: Row[], sent: Wrote<Row, O>[]) => Promise<Wrote<Row, unknown>[]>;
}) {
  let undoing = false;
  const runUndo = async () => {
    undoing = true;
    const sent = await sending;
    const { ok } = settled(sent);
    if (ok.length === 0) return false;
    const back = settled(await undo(ok, sent));
    if (back.skipped.length === 0) return true;
    say(
      back.ok.length
        ? `Undone for ${countWords(back.ok.length, ok.length)}. ${refusals(back.skipped, "undone")}`
        : refusals(back.skipped, "undone"),
    );
    return false;
  };
  const pressed = say(title(countWords(rows.length)), { undo: runUndo });
  void sending.then((sent) => {
    const { ok, skipped } = settled(sent);
    if (skipped.length === 0) return;
    unsay(pressed);
    if (ok.length === 0 || undoing) say(refusals(skipped, failed));
    else
      say(`${title(countWords(ok.length, rows.length))} ${refusals(skipped, failed)}`, {
        undo: runUndo,
      });
  });
}

/** A case's row marked followed or not, in the store, as the write is sent (RL-2). */
const followEdit = (on: boolean) => ({
  model: "case" as const,
  edit: (edits: StoreEdits<"case">, input: { case_id: string }) =>
    edits.update(input.case_id, (row) => ({ ...row, summary: { ...row.summary, following: on } })),
});

/** A case's row with its comments read, or back to what it had, in the store, as sent. */
const unreadEdit = (count: (caseId: string) => number) => ({
  model: "case" as const,
  edit: (edits: StoreEdits<"case">, input: { case_id: string }) =>
    edits.update(input.case_id, (row) => ({ ...row, unread_comments: count(input.case_id) })),
});

/**
 * The acts, and the dialog Remind opens, which the page draws once. `projectSlug` is where a case
 * opens on Reassign. Follow, Unfollow and Mark as read are soft writes on the reader's own marks:
 * each row changes in the store at the press and the toast says so then (FB-1, RL-2), not once
 * every answer and a read of the list are back; a refused row goes back and is said.
 */
export function useCaseActs(projectSlug: string): {
  follow: (rows: Row[], on: boolean) => void;
  markRead: (rows: Row[]) => void;
  remind: (items: RemindItem[]) => void;
  reassign: (row: Row, requirementId: string) => Promise<void>;
  dialog: ReactNode;
} {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [reminding, setReminding] = useState<RemindItem[] | null>(null);
  // The lists that show who follows and what is unread, read again once for the lot.
  const lists = [keys.lists("cases")];
  // A follow also changes whether each Project's Following View shows (lib/shown-views.ts).
  const followLists = [...lists, keys.lists("view-shown")];

  const follow = (rows: Row[], on: boolean) => {
    if (rows.length === 0) return;
    const verb = on
      ? { done: "Followed", failed: "followed", op: "follow-case", undo: "unfollow-case" }
      : { done: "Unfollowed", failed: "unfollowed", op: "unfollow-case", undo: "follow-case" };
    const body = (r: Row) => ({ project_id: r.project_id, case_id: r.id });
    const send = (of: Row[], op: string, mark: boolean) =>
      writeEach(queryClient, of, op as "follow-case" | "unfollow-case", body, followLists, {
        store: followEdit(mark),
        // Each case's in its Follow's own scope, so a case's own Follow lands in order with it.
        scopeOf: (r) => scopes.follow(r.id),
      });
    sayBulk({
      rows,
      title: (counted) => `${verb.done} ${counted}.`,
      failed: verb.failed,
      sending: send(rows, verb.op, on),
      undo: (ok) => send(ok, verb.undo, !on),
    });
  };

  const markRead = (rows: Row[]) => {
    if (rows.length === 0) return;
    const now = new Date().toISOString();
    const unread = new Map(rows.map((r) => [r.id, r.unread_comments]));
    sayBulk({
      rows,
      title: (counted) => `Marked ${counted} as read.`,
      failed: "marked",
      sending: writeEach(
        queryClient,
        rows,
        "mark-case-read",
        (r) => ({ project_id: r.project_id, case_id: r.id, read_through: now }),
        lists,
        { store: unreadEdit(() => 0) },
      ),
      // The comments' marker and the case's inbox group, each back where it stood.
      undo: (read, sent) => {
        const was = new Map(sent.flatMap((s) => (s.ok ? [[s.row.id, s.output] as const] : [])));
        return writeEach(
          queryClient,
          read,
          "mark-case-unread",
          (r) => ({
            project_id: r.project_id,
            case_id: r.id,
            read_through: was.get(r.id)?.was_read_through ?? null,
            inbox_read_through: was.get(r.id)?.was_inbox_read_through ?? null,
          }),
          [...lists, keys.lists("inbox"), keys.inboxCount()],
          { store: unreadEdit((id) => unread.get(id) ?? 0) },
        );
      },
    });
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
