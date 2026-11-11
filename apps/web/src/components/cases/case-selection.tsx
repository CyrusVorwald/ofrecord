import type { CaseListItem } from "@ofrecord/schemas";
import { useState } from "react";
import { OFFLINE_REASON } from "@/components/command-button";
import { decideOn, SelectedRows } from "@/components/selection/selected-rows";
import { type BarAction, barAction } from "@/components/selection/selection-bar";
import type { RowSelection } from "@/hooks/use-list-navigation";
import { ApiError } from "@/lib/api";
import { availability, type Leaves, ofTotal, type Sorted, sortRows } from "@/lib/bulk";
import type { BulkRow } from "@/lib/bulk-decide";
import { counted } from "@/lib/format";
import { useOnline } from "@/lib/online";
import { say } from "@/lib/toasts";
import {
  remindable,
  remindItem,
  toFollow,
  toRead,
  toRemind,
  toUnfollow,
  type useCaseActs,
} from "./case-acts";
import { pickedExportDetail, pickedExportRefused } from "./case-list-menu";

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

/** How each act names the cases it leaves, together (RL-14). */
const leavesOf = {
  follow: {
    some: (cases: string) => `You already follow ${cases}.`,
    all: (n: number) => `You already follow all ${n}.`,
  },
  unfollow: {
    some: (cases: string) => `You do not follow ${cases}.`,
    all: (n: number) => `You follow none of these ${n}.`,
  },
  read: {
    some: (cases: string) => `You have read everything on ${cases}.`,
    all: (n: number) => `You have read everything on all ${n}.`,
  },
  remind: {
    some: (cases: string) => `You cannot remind anyone on ${cases}.`,
    all: (n: number) => `You cannot remind anyone on these ${n}.`,
  },
} satisfies Record<string, Leaves>;

/**
 * The cases selected on a Project's list and what may be done to all of them
 * (docs/client/lists.md, Selection and bulk actions): Decide on N while every case selected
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
  asOf = false,
  onExport,
}: {
  rows: CaseListItem[];
  selection: RowSelection;
  hrefOf: (row: CaseListItem) => string;
  acts: ReturnType<typeof useCaseActs>;
  /** Whether the list is read as of an earlier time, when no one may remind. */
  asOf?: boolean;
  /** Exports the cases picked as CSV, where the list offers its export (second review N9). */
  onExport?: ((caseIds: readonly string[]) => Promise<unknown>) | undefined;
}) {
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const picked = rows.filter((row) => selection.ids.has(row.id));
  const n = picked.length;
  const cases = counted(n, "case");
  const decide = sortRows(
    picked,
    (row) => row.number,
    (row) =>
      row.summary.open_requirements.some((r) => r.waiting_on_you)
        ? undefined
        : `Case ${row.number} does not wait on you.`,
  );
  // The soft acts never wait on anything sent before them, an export of the picked cases
  // included (review S4, R2-N4): only a connection gates them.
  const of = (s: Sorted<CaseListItem>, leaves?: Leaves) =>
    online ? availability(s, n, leaves) : { enabled: false, disabledReason: OFFLINE_REASON };
  /** "3 cases", or "1 of 3 cases" when the act applies to some (RL-14). */
  const countWords = (s: Sorted<CaseListItem>) => ofTotal(s.ok.length, n, ["case", "cases"]);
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
  const remind = toRemind(picked, asOf);
  // In the bar, where attention is after picking, as Linear's bar offers its plural acts.
  const shown: BarAction[] = onExport
    ? [
        barAction({
          id: "bulk-export",
          label: "Export CSV",
          keywords: ["csv", "spreadsheet", "download", "export"],
          // Classed as the list menu's Export CSV is (re-check R3-N8): a write of the registry's,
          // not an engine command, server-confirmed and never undone, nothing shown before the
          // answer; its outside effect is the contract's `sensitive: outside`, which drafts it for
          // an outside client, and a background export's email is the existing notice.
          kind: "soft",
          detail: pickedExportDetail(n) ?? `Export ${cases} as CSV`,
          ...(busy
            ? { enabled: false, disabledReason: "Sending" }
            : !online
              ? { enabled: false, disabledReason: OFFLINE_REASON }
              : pickedExportRefused(n)
                ? { enabled: false, disabledReason: pickedExportRefused(n) }
                : {}),
          // A refusal, a list too long or one export already being built, is said in a toast.
          run: running(() =>
            onExport(picked.map((row) => row.id)).then(
              () => undefined,
              (error: unknown) => {
                say(error instanceof ApiError ? error.message : "The export could not be made.");
              },
            ),
          ),
        }),
      ]
    : [];
  const more: BarAction[] = [
    barAction({
      id: "bulk-follow",
      label: `Follow ${countWords(follow)}`,
      keywords: ["follow", "subscribe", "inbox"],
      ...of(follow, leavesOf.follow),
      run: () => acts.follow(follow.ok, true),
    }),
    barAction({
      id: "bulk-unfollow",
      label: `Unfollow ${countWords(unfollow)}`,
      keywords: ["unfollow", "unsubscribe", "inbox"],
      ...of(unfollow, leavesOf.unfollow),
      run: () => acts.follow(unfollow.ok, false),
    }),
    barAction({
      id: "bulk-read",
      label: `Mark ${countWords(read)} as read`,
      keywords: ["read", "comments", "unread"],
      ...of(read, leavesOf.read),
      run: () => acts.markRead(read.ok),
    }),
    barAction({
      id: "bulk-remind",
      label: `Remind people on ${countWords(remind)}…`,
      keywords: ["remind", "nudge", "chase"],
      kind: "focus",
      opens: true,
      ...of(remind, leavesOf.remind),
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
      actions={shown}
      more={more}
      links={() => picked.map(hrefOf)}
      decide={decideOn(decide, picked, bulkRowOf)}
    />
  );
}
