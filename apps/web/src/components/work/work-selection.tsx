import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { claimKeys } from "@/components/case/claim-button";
import { OFFLINE_REASON } from "@/components/command-button";
import { SelectedRows } from "@/components/selection/selected-rows";
import { type BarAction, barAction, barControlId } from "@/components/selection/selection-bar";
import type { RowSelection } from "@/hooks/use-list-navigation";
import { apiFetch } from "@/lib/api";
import {
  answered,
  availability,
  bulkSentence,
  type Sent,
  type Sorted,
  sendCaseCommand,
  sendEach,
  settleAll,
  sortRows,
} from "@/lib/bulk";
import type { BulkRow } from "@/lib/bulk-decide";
import { keys } from "@/lib/keys";
import { useOnline } from "@/lib/online";
import { rowOwner } from "@/lib/owner";
import { useSession } from "@/lib/session";
import { formatSnoozeTime, snoozePresets } from "@/lib/snooze";
import { say } from "@/lib/toasts";
import { assignmentOf, type WorkRow } from "@/lib/work";
import { PickWhen, snoozeKeys } from "./snooze-menu";

type Row = WorkRow;
const numberOf = (row: Row) => row.case_number;
type Send = (rows: Row[]) => Promise<Sent<Row>[]>;

/** What the bar's writes read again once all rows have answered. */
const reads = {
  invalidates: [keys.waitingCount(), keys.snoozedCount()],
  unechoed: [keys.lists("assignments")],
};

/** Takes or releases each row, a command each (2), the answers held as a single one's are. */
const claimEach =
  (queryClient: QueryClient, release: boolean): Send =>
  (rows) =>
    sendEach(rows, (row, options) =>
      sendCaseCommand(
        queryClient,
        "claim-assignment",
        {
          projectId: row.project_id,
          caseId: row.case_id,
          body: { requirement_id: row.requirement_id, ...(release ? { release: true } : {}) },
        },
        options,
      ),
    );

const snoozeEach =
  (until: (row: Row) => string): Send =>
  (rows) =>
    sendEach(rows, (row, options) =>
      apiFetch(
        "snooze-assignment",
        { assignment_id: assignmentOf(row), until: until(row) },
        options,
      ),
    );
const unsnoozeEach: Send = (rows) =>
  sendEach(rows, (row, options) =>
    apiFetch("unsnooze-assignment", { assignment_id: assignmentOf(row) }, options),
  );
/** Snoozes again until the time each had, those whose time is still to come. */
const resnoozeEach: Send = (rows) =>
  snoozeEach((row) => row.snoozed_until ?? "")(
    rows.filter((row) => row.snoozed_until && new Date(row.snoozed_until) > new Date()),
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
  take: { done: "Took", failed: "taken" },
  release: { done: "Released", failed: "released" },
  snooze: { done: "Snoozed", failed: "snoozed" },
  unsnooze: { done: "Unsnoozed", failed: "unsnoozed" },
};
type Verb = (typeof verbs)[keyof typeof verbs];

/**
 * Sends a bulk write on the rows it applies to, then says how it went in one toast, with Undo for
 * those it changed. The selection stays as it was, as Linear's does, so another action can follow;
 * the rows that left the list, as those snoozed, leave it.
 */
function useBulkRun() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const settle = (sent: Sent<Row>[]) =>
    settleAll(
      queryClient,
      sent.map((s) => (s.ok ? s.syncId : undefined)),
      reads,
    );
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
 * Selection and bulk actions): Take, Release, Snooze with its times and Pick a date, or in the Snoozed view
 * Unsnooze; Copy links; and Decide on N, which opens the bulk decide panel. Each is in the
 * registry, so the single row's key, ranked under it, and the palette act on the rows selected.
 * A write goes per row, four at a time, said in one toast with how many changed and why any could
 * not, whose Undo reverses those that changed; the selection stays, but for the rows that left.
 */
export function WorkSelection({
  rows,
  selection,
  hrefOf,
  snoozed = false,
}: {
  rows: Row[];
  selection: RowSelection;
  /** A row's address, which Copy links copies. */
  hrefOf: (row: Row) => string;
  snoozed?: boolean;
}) {
  const queryClient = useQueryClient();
  const reader = useSession().actor.id;
  const picked = rows.filter((row) => selection.ids.has(row.id));
  const { busy, run } = useBulkRun();
  const waits = waitingFor(busy, useOnline());
  const [menu, setMenu] = useState<string | undefined>(undefined);
  const [picking, setPicking] = useState(false);
  const snoozeUntil = (at: Date) =>
    void run(
      snooze,
      verbs.snooze,
      snoozeEach(() => at.toISOString()),
      unsnoozeEach,
    );
  const of = (sorted: Sorted<Row>) =>
    waits ? { enabled: false, disabledReason: waits } : availability(sorted, picked.length);
  const sorted = (reasonOf: (row: Row) => string | undefined) =>
    sortRows(picked, numberOf, reasonOf);
  const owner = (row: Row) => rowOwner(row, reader)?.action;

  const take = sorted((row) =>
    owner(row) === "take"
      ? undefined
      : `Case ${row.case_number} is not in a pool you may take from.`,
  );
  const release = sorted((row) =>
    owner(row) === "release" ? undefined : `Case ${row.case_number} is not yours to release.`,
  );
  const snooze = sorted((row) =>
    row.overdue ? `Case ${row.case_number} is overdue, so it stays in your work.` : undefined,
  );
  const decide = sorted((row) =>
    row.requirement_kind === "submission"
      ? `Case ${row.case_number} asks for a file, not a decision.`
      : undefined,
  );
  const now = new Date();
  const actions: BarAction[] = [];
  if (!snoozed && take.ok.length)
    actions.push(
      barAction({
        id: "bulk-take",
        label: "Take",
        key: claimKeys.take,
        kind: "command",
        ...of(take),
        run: () =>
          run(take, verbs.take, claimEach(queryClient, false), claimEach(queryClient, true)),
      }),
    );
  if (!snoozed && release.ok.length)
    actions.push(
      barAction({
        id: "bulk-release",
        label: "Release",
        key: claimKeys.release,
        kind: "command",
        ...of(release),
        run: () =>
          run(release, verbs.release, claimEach(queryClient, true), claimEach(queryClient, false)),
      }),
    );
  if (!snoozed)
    actions.push(
      barAction({
        id: "bulk-snooze",
        label: "Snooze",
        key: snoozeKeys.snooze,
        kind: "focus",
        opens: true,
        ...of(snooze),
        run: () => setMenu("bulk-snooze"),
        choices: {
          label: "Snooze until",
          items: [
            ...snoozePresets(now).map((preset) => ({
              id: preset.id,
              label: preset.label,
              hint: formatSnoozeTime(preset.at, now).replace(/^(today|tomorrow), /, ""),
              run: () => snoozeUntil(preset.at),
            })),
            { id: "pick", label: "Pick a date", separated: true, run: () => setPicking(true) },
          ],
        },
      }),
    );
  else {
    const all = sorted(() => undefined);
    actions.push(
      barAction({
        id: "bulk-unsnooze",
        label: "Unsnooze",
        key: snoozeKeys.unsnooze,
        ...of(all),
        run: () => run(all, verbs.unsnooze, unsnoozeEach, resnoozeEach),
      }),
    );
  }
  return (
    <>
      <PickWhen
        anchor={() => document.getElementById(barControlId("bulk-snooze"))}
        open={picking}
        onOpenChange={setPicking}
        onPick={(at) => {
          setPicking(false);
          snoozeUntil(at);
        }}
      />
      <SelectedRows
        selection={selection}
        count={picked.length}
        actions={actions}
        links={() => picked.map(hrefOf)}
        decide={
          !snoozed && decide.ok.length
            ? { rows: () => picked.map(bulkRowOf), reason: decide.skipped[0]?.reason }
            : undefined
        }
        menu={menu}
        onMenu={setMenu}
      />
    </>
  );
}
