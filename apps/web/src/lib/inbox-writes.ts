import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { counted } from "@/lib/format";
import type { Input, Output } from "./api";
import {
  formatSnooze,
  type InboxNotice,
  type InboxRow,
  isReminders,
  newestOf,
  unreadIn,
} from "./inbox";
import { keys } from "./keys";
import { laterOrSame } from "./sync";
import { inboxCount, inboxCountAt } from "./tables";
import { say } from "./toasts";
import type { StoreEdits } from "./writes";
import { answeredAt, scopes, usePendingValue, useUndoableWrite, useWrite } from "./writes";

// The Inbox's writes (ADR 0012): each a soft write of the reader's own, over groups, made in the
// client store as it is sent so the row changes at once, and undone there if the server refuses it.
// The badge shows them while they are sent, from their own inputs (web A-3), and is read again once
// each is answered. All go in one scope, so they reach the server in the order made.

type Change = (row: InboxRow) => InboxRow;
type Edits = StoreEdits<"inbox">;

// The scope lets each write go at the answer before it, so quick triage is never held behind an
// echo's wait or a read of the count, and the order the server hears them is kept.
const reads = {
  invalidates: [keys.inboxCount()],
  scope: scopes.inbox(),
  releaseOnAnswer: true as const,
};

const asRead = (notice: InboxNotice): InboxNotice => ({ ...notice, unread: false });
const asUnread = (notice: InboxNotice): InboxNotice => ({ ...notice, unread: true });

const readRow: Change = (row) => ({
  ...row,
  unread: false,
  marked_unread_at: null,
  main: asRead(row.main),
  others: row.others.map(asRead),
});
const unreadRow: Change = (row) => ({
  ...row,
  unread: true,
  marked_unread_at: new Date().toISOString(),
  main: asUnread(row.main),
  others: row.others.map(asUnread),
});
const doneRow: Change = (row) => ({ ...row, done: true });

/** The change, made in the store to each group `keysOf` names in the write's input. */
const each =
  <I>(keysOf: (input: I) => readonly string[], change: (input: I) => Change) =>
  (edits: Edits, input: I) => {
    for (const key of keysOf(input)) edits.update(key, change(input) as never);
  };
const groupsOf = (input: { group_keys: string[] }) => input.group_keys;

/**
 * How each Inbox write moves the badge, by the input it is sent with, worked out from the rows it
 * was made on as it is made: by a number, or to 0 for every group read.
 */
const moves = new WeakMap<object, number | "all">();

/** `input`, moving the badge by `move` while it is sent. */
const moving = <I extends object>(input: I, move: number | "all"): I => {
  moves.set(input, move);
  return input;
};

/**
 * The badge beside Inbox: how many groups are unread, not snoozed, and not Done. It is the
 * server's count with each Inbox write still being sent laid over it in the order made, until a
 * read of the count holds the write: one made at or after the feed position the write was answered
 * at (ADR 0011). So a read that left before a write never undoes what the badge shows of it, and
 * one that already holds it is never moved by it again.
 */
export function useInboxBadge(): number | undefined {
  const queryClient = useQueryClient();
  const count = useQuery(inboxCount).data;
  const sending = usePendingValue<object>(scopes.inbox());
  if (count === undefined) return undefined;
  const readAt = inboxCountAt(queryClient);
  return sending.reduce<number>((shown, input) => {
    const move = moves.get(input);
    const at = answeredAt(input);
    if (move === undefined || (at !== undefined && readAt !== undefined && laterOrSame(readAt, at)))
      return shown;
    return move === "all" ? 0 : Math.max(0, shown + move);
  }, count);
}

type Groups = Output<"mark-inbox-done">["groups"];
const restoreDone = (groups: Groups) => ({
  groups: groups.map((g) => ({ group_key: g.group_key, done_through: g.previous.done_through })),
});

/**
 * What a write over groups was done to, as its toast names it (Linear's "Undo set priority of
 * DX-44"): "Case 8" for one group about a case, else how many notices, from the rows the store held
 * as the write was sent.
 */
/** Done's toast: what it cleared, and for one case an ask still owed, so clearing never reads as done. */
function doneTitle(
  before: Map<string, unknown>,
  keys: readonly string[],
  stillOwed: (row: InboxRow) => string | undefined,
): string {
  const one =
    keys.length === 1 ? (before.get(keys[0] as string) as InboxRow | undefined) : undefined;
  const owed = one && stillOwed(one);
  const done = `Done for ${subjectOf(before, keys)}`;
  return owed ? `${done}. ${owed} in My work` : done;
}

function subjectOf(before: Map<string, unknown>, keys: readonly string[]): string {
  const one =
    keys.length === 1 ? (before.get(keys[0] as string) as InboxRow | undefined) : undefined;
  if (one?.case) return `Case ${one.case.number}`;
  if (one && isReminders(one)) return "Reminders";
  return counted(keys.length, "notice");
}

/**
 * The Inbox's writes on rows the reader is shown: read, unread, Done and its undo, snooze, every
 * row read, and every read row Done. Done and snooze say so in a toast with Undo, which `onUndone`
 * hears with the groups it brought back, so the page can choose them again.
 */
export function useInboxWrites({
  onUndone,
  stillOwed = () => undefined,
}: {
  onUndone?: (keys: string[]) => void;
  /** What a row told of still waits on the reader ("Approval still waits on you"), so Done says it is still owed. */
  stillOwed?: (row: InboxRow) => string | undefined;
} = {}) {
  // The rows a write over the whole inbox changes, as the store held them when it was sent.
  const sweep = useRef<string[]>([]);
  const markRead = useWrite("mark-inbox-read", {
    ...reads,
    store: { model: "inbox", edit: each(groupsOf, () => readRow) },
  });
  const markUnread = useWrite("mark-inbox-unread", {
    ...reads,
    store: { model: "inbox", edit: each(groupsOf, () => unreadRow) },
  });
  const markAllRead = useWrite("mark-all-inbox-read", {
    ...reads,
    store: {
      model: "inbox",
      edit: each(
        () => sweep.current,
        () => readRow,
      ),
    },
  });
  const undone = (groups: Groups) => () => onUndone?.(groups.map((g) => g.group_key));
  // Said as it is sent, so Z pressed at once undoes it (Linear's Done).
  const markDone = useUndoableWrite("mark-inbox-done", {
    ...reads,
    store: { model: "inbox", edit: each(groupsOf, () => doneRow) },
  });
  const markReadDone = useUndoableWrite("mark-read-inbox-done", {
    ...reads,
    store: {
      model: "inbox",
      edit: each(
        () => sweep.current,
        () => doneRow,
      ),
    },
    undo: (_input, output) =>
      output.groups.length === 0
        ? { title: "No read notices to mark done" }
        : {
            title: `Marked ${counted(output.groups.length, "read notice")} done`,
            revert: (send) => send("undo-inbox-done", restoreDone(output.groups)),
          },
  });
  const snooze = useUndoableWrite("snooze-inbox", {
    ...reads,
    store: {
      model: "inbox",
      edit: each(groupsOf, (input: Input<"snooze-inbox">) => (row) => ({
        ...row,
        snoozed_until: input.until,
      })),
    },
    undo: (input, output, { before }) => ({
      title: `Snoozed ${subjectOf(before, input.group_keys)} until ${formatSnooze(new Date(input.until))}`,
      revert: async (send) => {
        const woken = output.groups.filter((g) => g.previous.snoozed_until === null);
        if (woken.length)
          await send("unsnooze-inbox", { group_keys: woken.map((g) => g.group_key) });
        undone(output.groups)();
      },
    }),
  });
  const unsnooze = useWrite("unsnooze-inbox", {
    ...reads,
    store: {
      model: "inbox",
      edit: each(groupsOf, () => (row) => ({
        ...row,
        snoozed_until: null,
        moved_to_inbox_at: new Date().toISOString(),
      })),
    },
  });

  // Undo of a Done the server made (a decision's): the row shows again at once, as Done's own
  // Undo puts it back.
  const undoDone = useWrite("undo-inbox-done", {
    ...reads,
    store: {
      model: "inbox",
      edit: each(
        (input: Input<"undo-inbox-done">) => input.groups.map((g) => g.group_key),
        () => (row) => ({ ...row, done: false }),
      ),
    },
  });

  const keysOf = (rows: InboxRow[]) => rows.map((row) => row.id);
  return {
    /** Reads `rows` up to the newest notice each shows, so one that arrives after stays new. */
    read: (rows: InboxRow[]) => {
      const unread = rows.filter((row) => row.unread);
      if (!unread.length) return;
      const through = unread.map(newestOf).sort().at(-1);
      markRead.mutate(
        moving({ group_keys: keysOf(unread), ...(through ? { through } : {}) }, -unreadIn(unread)),
      );
    },
    unread: (rows: InboxRow[]) => {
      if (!rows.length) return;
      const move = rows.filter((r) => !r.unread && r.snoozed_until === null).length;
      markUnread.mutate(moving({ group_keys: keysOf(rows) }, move));
    },
    /** Every group read, `held` the rows the store holds, which change at once. */
    allRead: (held: InboxRow[]) => {
      sweep.current = keysOf(held.filter((row) => row.unread));
      markAllRead.mutate(moving({}, "all"));
    },
    done: (rows: InboxRow[]) => {
      if (!rows.length) return;
      const through = rows.map(newestOf).sort().at(-1);
      const before = new Map<string, unknown>(rows.map((row) => [row.id, row]));
      void markDone.sendSaying(
        moving({ group_keys: keysOf(rows), ...(through ? { through } : {}) }, -unreadIn(rows)),
        {
          title: doneTitle(before, keysOf(rows), stillOwed),
          revert: async (send, output) => {
            await send("undo-inbox-done", restoreDone(output.groups));
            undone(output.groups)();
          },
        },
      );
    },
    /** Every read group Done, `held` the rows the store holds, the read ones leaving at once. */
    readDone: (held: InboxRow[]) => {
      sweep.current = keysOf(held.filter((row) => !row.unread && row.snoozed_until === null));
      markReadDone.mutate({});
    },
    snooze: (rows: InboxRow[], until: Date) => {
      if (!rows.length) return;
      snooze.mutate(
        moving({ group_keys: keysOf(rows), until: until.toISOString() }, -unreadIn(rows)),
      );
    },
    /**
     * A decision made from the pane, which the server confirmed and which marked `row` Done once
     * nothing on its case still waited on the reader: the Inbox's own toast says so, and its Undo
     * brings the row back, read, never the decision (review S3). Undo marks Done through just
     * before the oldest notice the row showed, so it shows them all again.
     */
    decidedDone: (row: InboxRow) => {
      const oldest = [row.main, ...row.others].map((n) => n.created_at).sort()[0];
      if (!oldest) return;
      const through = new Date(Date.parse(oldest) - 1).toISOString();
      const before = new Map<string, unknown>([[row.id, row]]);
      say(`Done for ${subjectOf(before, [row.id])}`, {
        undo: () =>
          undoDone
            .mutateAsync({ groups: [{ group_key: row.id, done_through: through }] })
            .then(() => onUndone?.([row.id]))
            .catch(() => false),
      });
    },
    unsnooze: (rows: InboxRow[]) => {
      if (!rows.length) return;
      const move = rows.filter((row) => row.unread).length;
      unsnooze.mutate(moving({ group_keys: keysOf(rows) }, move));
    },
  };
}
