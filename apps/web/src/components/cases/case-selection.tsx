import type { CaseListItem } from "@ofrecord/schemas";
import { useState } from "react";
import { OFFLINE_REASON } from "@/components/command-button";
import { decideOn, SelectedRows } from "@/components/selection/selected-rows";
import { type BarAction, barAction } from "@/components/selection/selection-bar";
import type { RowSelection } from "@/hooks/use-list-navigation";
import { availability, type Sorted, sortRows } from "@/lib/bulk";
import type { BulkRow } from "@/lib/bulk-decide";
import { useOnline } from "@/lib/online";
import { useSession } from "@/lib/session";
import {
  remindable,
  remindItem,
  toFollow,
  toRead,
  toRemind,
  toUnfollow,
  type useCaseActs,
} from "./case-acts";

/**
 * A case as the bulk decide panel shows it: its one requirement waiting on the reader, or none
 * where several wait, which the panel leaves out with why.
 */
const bulkRowOf = (row: CaseListItem): BulkRow => {
  const waiting = row.summary.open_requirements.filter((r) => r.waiting_on_you);
  const only = waiting.length === 1 ? waiting[0] : undefined;
  return {
    id: row.id,
    projectId: row.project_id,
    caseId: row.id,
    caseNumber: row.number,
    title: row.title,
    requirementId: only?.id,
    requirementName: only?.name,
    onBehalfOf: null,
    fact: undefined,
  };
};

/**
 * The cases selected on a Project's list and what may be done to all of them
 * (docs/client-architecture.md, Selection and bulk actions): Decide on N while every case selected
 * waits on the reader, which opens the bulk decide panel, in the bar beside Actions; and, in the
 * palette on the rows selected, as Linear's plural actions are, Follow and Unfollow, Mark as read,
 * Remind, and Copy links. A soft write goes per case, four at a time, said in one toast with Undo;
 * Remind opens its dialog, which previews each case's reminder before any is sent. A case's row
 * carries no claim, which is My work's.
 */
export function CaseSelection({
  rows,
  selection,
  hrefOf,
  acts,
}: {
  rows: CaseListItem[];
  selection: RowSelection;
  hrefOf: (row: CaseListItem) => string;
  acts: ReturnType<typeof useCaseActs>;
}) {
  const session = useSession();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const picked = rows.filter((row) => selection.ids.has(row.id));
  const n = picked.length;
  const cases = `${n} ${n === 1 ? "case" : "cases"}`;
  const decide = sortRows(
    picked,
    (row) => row.number,
    (row) =>
      row.summary.open_requirements.some((r) => r.waiting_on_you)
        ? undefined
        : `Case ${row.number} does not wait on you.`,
  );
  const of = (s: Sorted<CaseListItem>) =>
    busy
      ? { enabled: false, disabledReason: "Sending" }
      : online
        ? availability(s, n)
        : { enabled: false, disabledReason: OFFLINE_REASON };
  const running = (run: () => Promise<void>) => async () => {
    setBusy(true);
    try {
      await run();
    } finally {
      setBusy(false);
    }
  };
  const follow = toFollow(picked);
  const unfollow = toUnfollow(picked);
  const read = toRead(picked);
  const remind = toRemind(picked, session);
  const more: BarAction[] = [
    barAction({
      id: "bulk-follow",
      label: `Follow ${cases}`,
      keywords: ["follow", "subscribe", "inbox"],
      ...of(follow),
      run: running(() => acts.follow(follow.ok, true)),
    }),
    barAction({
      id: "bulk-unfollow",
      label: `Unfollow ${cases}`,
      keywords: ["unfollow", "unsubscribe", "inbox"],
      ...of(unfollow),
      run: running(() => acts.follow(unfollow.ok, false)),
    }),
    barAction({
      id: "bulk-read",
      label: `Mark ${cases} as read`,
      keywords: ["read", "comments", "unread"],
      ...of(read),
      run: running(() => acts.markRead(read.ok)),
    }),
    barAction({
      id: "bulk-remind",
      label: `Remind people on ${cases}…`,
      keywords: ["remind", "nudge", "chase"],
      kind: "focus",
      opens: true,
      ...of(remind),
      run: () =>
        acts.remind(
          // Each requirement of each case someone else can act on, each its own line.
          remind.ok.flatMap((row) => remindable(row).map((r) => remindItem(row, r))),
        ),
    }),
  ];
  return (
    <SelectedRows
      selection={selection}
      count={n}
      noun={["case", "cases"]}
      actions={[]}
      more={more}
      links={() => picked.map(hrefOf)}
      decide={decideOn(decide, picked, bulkRowOf)}
    />
  );
}
