import type { CaseDetail } from "@ofrecord/schemas";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useMemo } from "react";
import { apiFetch } from "./api";
import {
  type InboxRow,
  type InboxStandings,
  isReminders,
  noticesOf,
  owedOf,
  remindersSummary,
  remindersWords,
} from "./inbox";
import { keys } from "./keys";

/**
 * Where the asks of the notices the Inbox shows stand now (wave 7, IW-1): a read of its own beside
 * the rows (`list-inbox-standings`), since it changes with the case, not the notice. Every change to
 * a case and every command the reader applies reads it again (`events.ts`, `command.ts`), so a row
 * never says an ask waits on the reader once they decided it.
 */
const standingsQuery = (noticeIds: string[]) =>
  queryOptions({
    queryKey: keys.lists("inbox-standings", { notice_ids: noticeIds }),
    queryFn: ({ signal }) =>
      apiFetch("list-inbox-standings", { notice_ids: noticeIds }, { signal }),
    enabled: noticeIds.length > 0,
    staleTime: 0,
  });

/** The standings of `rows`' asking notices, read as the rows show; none until the read answers. */
export function useInboxStandings(rows: InboxRow[]): InboxStandings {
  const ids = useMemo(
    () =>
      rows
        .flatMap(noticesOf)
        .filter((n) => n.requirement)
        .map((n) => n.id)
        .sort()
        .slice(0, 200),
    [rows],
  );
  return useQuery(standingsQuery(ids)).data?.standings ?? {};
}

/**
 * The reader's folded reminders, each as My work lists its ask and where it stands (wave 7, IW-2;
 * `list-inbox-reminders`), which the Reminders row's pane lists. Read again on every change to a
 * case and every notice, as the standings are.
 */
export const inboxRemindersQuery = queryOptions({
  queryKey: keys.lists("inbox-reminders"),
  queryFn: ({ signal }) => apiFetch("list-inbox-reminders", {}, { signal }),
  staleTime: 0,
});

export const StandingsContext = createContext<InboxStandings>({});

export const useStandings = () => useContext(StandingsContext);

/**
 * What a row told of that still waits on the reader, "Approval still waits on you": its ask, as its
 * standing says, unless the case as the client holds it already says otherwise, as after the
 * reader's own decision in the pane; for the folded reminders, how many still wait (IW-2).
 */
export function useStillOwed(): (row: InboxRow) => string | undefined {
  const standings = useStandings();
  const queryClient = useQueryClient();
  return (row) => {
    if (isReminders(row)) {
      const summary = remindersSummary(row, standings);
      return summary.still ? remindersWords(summary).still : undefined;
    }
    const owed = owedOf(row, standings)?.requirement;
    if (!owed || !row.case) return undefined;
    const detail = queryClient.getQueryData<CaseDetail>(keys.caseDetail(row.case.id));
    return detail && !detail.evaluation.waitingOnYou.includes(owed.id)
      ? undefined
      : `${owed.name} still waits on you`;
  };
}
