import type { CaseListItem } from "@ofrecord/schemas";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { RemindDialog, type RemindItem } from "@/components/selection/remind-dialog";
import {
  answered,
  bulkSentence,
  type Each,
  type Sorted,
  sayUndone,
  sortRows,
  writeEach,
} from "@/lib/bulk";
import { counted } from "@/lib/format";
import { keys } from "@/lib/keys";
import { say, unsay } from "@/lib/toasts";
import { type StoreEdits, scopes } from "@/lib/writes";

// What the reader does to cases from a list, beside opening and deciding (wave 7, CL-3): follow or
// unfollow, mark read, remind, and reassign, each from a row's menu, the keys, or the palette on
// the rows selected. Follow and read are soft writes, one per case, said in one toast with Undo;
// remind is a command, previewed and sent case by case in its dialog; reassign opens the case's
// own form, where the eligible people and the confirmation are.

type Row = CaseListItem;
const numberOf = (row: Row) => row.number;

/** Which rows an act applies to, each one that does not with why, in the client's own words. */
const sorted = (rows: Row[], reasonOf: (row: Row) => string | undefined): Sorted<Row> =>
  sortRows(rows, numberOf, reasonOf);

export const toFollow = (rows: Row[]) =>
  sorted(rows, (r) => (r.summary.following ? `You already follow Case ${r.number}.` : undefined));
export const toUnfollow = (rows: Row[]) =>
  sorted(rows, (r) => (r.summary.following ? undefined : `You do not follow Case ${r.number}.`));
/** A row with comments the reader has not read, which names the newest of them. */
type Unread = Row & { last_comment_at: string };
export const hasUnread = (r: Row): r is Unread => r.last_comment_at !== null;

export const toRead = (rows: Row[]) =>
  sorted(rows, (r) =>
    hasUnread(r) ? undefined : `Case ${r.number} has no comments you have not read.`,
  );

/** The open requirements a reminder on a case may be about: each someone else can act on. */
export const remindable = (row: Row) =>
  row.summary.open_requirements.filter((r) => !r.no_one_able && !r.waiting_on_you);

/**
 * The cases a reminder may go on: those the server says the reader may remind on, waiting on
 * someone. A list read `asOf` an earlier time says no one may remind, so it says that, not who
 * started the case.
 */
export const toRemind = (rows: Row[], asOf = false) =>
  sorted(rows, (r) =>
    asOf
      ? `Case ${r.number} is shown as it was at an earlier time. Read the list as of now to remind its people.`
      : !r.summary.may_remind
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
  sending: Promise<Each<Row, O>[]>;
  undo: (ok: Row[], sent: Each<Row, O>[]) => Promise<Each<Row, unknown>[]>;
}) {
  let undoing = false;
  const runUndo = async () => {
    undoing = true;
    const sent = await sending;
    const { ok } = answered(sent, numberOf);
    if (ok.length === 0) return false;
    return sayUndone(answered(await undo(ok, sent), numberOf), ok.length);
  };
  const pressed = say(title(countWords(rows.length)), { undo: runUndo });
  void sending.then((sent) => {
    const { ok, skipped } = answered(sent, numberOf);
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
const unreadEdit = (was: (caseId: string) => Pick<Row, "unread_comments" | "last_comment_at">) => ({
  model: "case" as const,
  edit: (edits: StoreEdits<"case">, input: { case_id: string }) =>
    edits.update(input.case_id, (row) => ({ ...row, ...was(input.case_id) })),
});
const allRead = { unread_comments: 0, last_comment_at: null };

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
      ? ({
          done: "Followed",
          failed: "followed",
          op: "follow-case",
          undo: "unfollow-case",
        } as const)
      : ({
          done: "Unfollowed",
          failed: "unfollowed",
          op: "unfollow-case",
          undo: "follow-case",
        } as const);
    const body = (r: Row) => ({ project_id: r.project_id, case_id: r.id });
    const send = (of: Row[], op: "follow-case" | "unfollow-case", mark: boolean) =>
      writeEach(queryClient, of, op, body, followLists, {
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

  const markRead = (shown: Row[]) => {
    // Through the newest comment each row showed, so one posted since stays unread.
    const rows = shown.filter(hasUnread);
    if (rows.length === 0) return;
    const unread = new Map(
      rows.map((r) => [
        r.id,
        { unread_comments: r.unread_comments, last_comment_at: r.last_comment_at },
      ]),
    );
    sayBulk({
      rows,
      title: (counted) => `Marked ${counted} as read.`,
      failed: "marked",
      sending: writeEach(
        queryClient,
        rows,
        "mark-case-read",
        (r) => ({
          project_id: r.project_id,
          case_id: r.id,
          read_through: r.last_comment_at,
        }),
        lists,
        { store: unreadEdit(() => allRead) },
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
          { store: unreadEdit((id) => unread.get(id) ?? allRead) },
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
