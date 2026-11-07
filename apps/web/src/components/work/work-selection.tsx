import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { claimKeys } from "@/components/case/claim-button";
import { OFFLINE_REASON } from "@/components/command-button";
import { decideOn, SelectedRows } from "@/components/selection/selected-rows";
import { type BarAction, barAction } from "@/components/selection/selection-bar";
import type { RowSelection } from "@/hooks/use-list-navigation";
import {
  answered,
  availability,
  bulkSentence,
  type Sent,
  type Sorted,
  sendEach,
  settleEach,
  sortRows,
} from "@/lib/bulk";
import type { BulkRow } from "@/lib/bulk-decide";
import { commandInput } from "@/lib/command";
import { useOnline } from "@/lib/online";
import { rowOwner } from "@/lib/owner";
import { useSession } from "@/lib/session";
import { say } from "@/lib/toasts";
import type { WorkRow } from "@/lib/work";

type Row = WorkRow;
const numberOf = (row: Row) => row.case_number;
type Send = (rows: Row[]) => Promise<Sent<Row>[]>;

/** Takes or releases each row, a command each (2), sent as a single one is. */
const claimEach =
  (queryClient: QueryClient, release: boolean): Send =>
  (rows) =>
    sendEach(queryClient, rows, "claim-assignment", (row) =>
      commandInput(
        "claim-assignment",
        { requirement_id: row.requirement_id, ...(release ? { release: true } : {}) },
        { projectId: row.project_id, caseId: row.case_id },
      ),
    );

/** A row of My work as the bulk decide panel shows it. */
const bulkRowOf = (row: Row): BulkRow => ({
  id: row.id,
  projectId: row.project_id,
  caseId: row.case_id,
  caseNumber: row.case_number,
  title: row.case_title,
  requirementId: row.requirement_id,
  requirementName: row.requirement_name,
  onBehalfOf: row.on_behalf_of,
  fact: row.facts[0],
});

/** What each bulk write is called once done, and for the rows it could not change. */
const verbs = {
  take: { done: "Assigned", after: " to you", failed: "assigned to you" },
  release: { done: "Unassigned you from", failed: "unassigned" },
};
type Verb = (typeof verbs)[keyof typeof verbs];

/**
 * Sends a bulk write on the rows it applies to, then says how it went in one toast, with Undo for
 * those it changed. The selection stays as it was, as Linear's does, so another action can follow;
 * the rows that left the list leave it.
 */
function useBulkRun() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const settle = (sent: Sent<Row>[]) => settleEach(queryClient, sent);
  const reverse = async (changed: Row[], undo: Send) => {
    const sent = await undo(changed);
    await settle(sent);
    const { ok, skipped } = answered(sent, numberOf);
    if (skipped.length) say(bulkSentence({ done: "", failed: "undone" }, 0, skipped));
    // Undone, said once any row was.
    return ok.length > 0;
  };
  const run = async (sorted: Sorted<Row>, verb: Verb, send: Send, undo: Send) => {
    setBusy(true);
    try {
      const sent = await send(sorted.ok);
      await settle(sent);
      const { ok: changed, skipped: refused } = answered(sent, numberOf);
      const left = [...sorted.skipped, ...refused];
      say(
        bulkSentence(verb, changed.length, left),
        changed.length ? { undo: () => reverse(changed, undo) } : {},
      );
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

/** Why the rows' writes wait: sending, or offline. */
const waitingFor = (busy: boolean, online: boolean) =>
  busy ? "Sending" : online ? undefined : OFFLINE_REASON;

/**
 * The rows selected on My work and what may be done to all of them (docs/client-architecture.md,
 * Selection and bulk actions): Assign to me, Unassign me, and Decide on N, which opens the bulk decide panel,
 * in the bar, and Copy links in the palette. Each is in the registry, so the single row's key, ranked under it, and the palette
 * act on the rows selected; the bar shows once two or more are. A write goes per row, four at a
 * time, said in one toast with how many changed and why any could not, whose Undo reverses those
 * that changed; the selection stays, but for the rows that left.
 */
export function WorkSelection({
  rows,
  selection,
  hrefOf,
}: {
  rows: Row[];
  selection: RowSelection;
  /** A row's address, which Copy links copies. */
  hrefOf: (row: Row) => string;
}) {
  const queryClient = useQueryClient();
  const reader = useSession().actor.id;
  const picked = rows.filter((row) => selection.ids.has(row.id));
  const { busy, run } = useBulkRun();
  const waits = waitingFor(busy, useOnline());
  const of = (sorted: Sorted<Row>) =>
    waits ? { enabled: false, disabledReason: waits } : availability(sorted, picked.length);
  const sorted = (reasonOf: (row: Row) => string | undefined) =>
    sortRows(picked, numberOf, reasonOf);
  const owner = (row: Row) => rowOwner(row, reader)?.action;

  const take = sorted((row) =>
    owner(row) === "take"
      ? undefined
      : `Case ${row.case_number} is not one you may assign to yourself.`,
  );
  const release = sorted((row) =>
    owner(row) === "release" ? undefined : `Case ${row.case_number} is not yours to release.`,
  );
  const decide = sorted((row) =>
    row.requirement_kind === "submission"
      ? `Case ${row.case_number} asks for a file, not a decision.`
      : undefined,
  );
  const actions: BarAction[] = [
    barAction({
      id: "bulk-take",
      label: "Assign to me",
      // I assigns the rows, or unassigns them once all are the reader's, as Linear's I toggles.
      ...(take.ok.length || !release.ok.length ? { key: claimKeys.take } : {}),
      kind: "command",
      ...of(take),
      run: () => run(take, verbs.take, claimEach(queryClient, false), claimEach(queryClient, true)),
    }),
    barAction({
      id: "bulk-release",
      label: "Unassign me",
      ...(take.ok.length || !release.ok.length ? {} : { key: claimKeys.release }),
      kind: "command",
      ...of(release),
      run: () =>
        run(release, verbs.release, claimEach(queryClient, true), claimEach(queryClient, false)),
    }),
  ];
  return (
    <SelectedRows
      selection={selection}
      count={picked.length}
      noun={["assignment", "assignments"]}
      minimum={2}
      actions={actions}
      links={() => picked.map(hrefOf)}
      decide={decideOn(decide, picked, bulkRowOf)}
    />
  );
}
