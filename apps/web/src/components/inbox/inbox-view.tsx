import type { CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useCallback, useLayoutEffect, useMemo, useState } from "react";
import { DECISION, focusDecision } from "@/components/case/decision-panel";
import { FirstSteps, NotHere } from "@/components/empty-states";
import { HiddenByFilters } from "@/components/hidden-by-filters";
import { selectionRun } from "@/components/list-rows";
import { copyLinkAction } from "@/components/row-menu";
import { selectAction } from "@/components/selection/row-checkbox";
import type { Pages } from "@/components/show-more";
import { clearChoice, SplitView, useChoice, usePrefetch } from "@/components/split-view";
import { WhenChooser } from "@/components/when-chooser";
import { useDwellRead } from "@/hooks/use-dwell-read";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import { useWide } from "@/hooks/use-wide";
import { type Action, bind, inGroup, useActions } from "@/lib/actions";
import type { CaseSearch } from "@/lib/case";
import { counted } from "@/lib/format";
import {
  anchorOf,
  filtered,
  type InboxPatch,
  type InboxRow,
  type InboxSearch,
  isReminders,
  listKeyOf,
  noFilters,
  orderInbox,
  requirementOf,
  snapshotRead,
  stableRows,
} from "@/lib/inbox";
import { useStillOwed } from "@/lib/inbox-standings";
import { useInboxBadge, useInboxWrites } from "@/lib/inbox-writes";
import { nextRow } from "@/lib/next-row";
import { projectKeys } from "@/lib/project-key";
import { replicaOf } from "@/lib/replica";
import { projectList } from "@/lib/tables";
import { undoLatest, useMayUndo } from "@/lib/toasts";
import { InboxList, type InboxRowLink, inboxRowId } from "./inbox-list";
import { InboxPane } from "./inbox-pane";
import { InboxHeader } from "./inbox-tools";

/** The Inbox's keys, as Linear's (docs/client/inbox.md, The Inbox). */
const INBOX_KEYS = {
  done: bind("e"),
  doneBack: bind("Backspace"),
  undo: bind("z"),
  read: bind("u"),
  allRead: bind("u", { alt: true }),
  readDone: bind("Backspace", { shift: true }),
  snooze: bind("h"),
  decide: bind("d"),
};

/**
 * The rows as the list shows them, held steady as Linear's inbox holds them: ordered as asked,
 * each row's read state taken when the list first shows it, so with Show unread only a row read
 * since stays; a new group goes on top, and rows on screen never move under the reader until the
 * list changes (its filters, order, or a visit).
 */
function useStableInbox(rows: InboxRow[], search: InboxSearch) {
  const list = listKeyOf(search);
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  // The flags of the rows seen, kept in state for the list shown and begun again when it changes;
  // the rows first seen in a render join it, as a new map, once that render commits.
  const [seen, setSeen] = useState(() => ({
    list,
    map: new Map<string, boolean>() as ReadonlyMap<string, boolean>,
  }));
  if (seen.list !== list) setSeen({ list, map: new Map() });
  const map = seen.list === list ? seen.map : new Map<string, boolean>();
  const { flags: firstSeen, added } = snapshotRead(rows, map);
  useLayoutEffect(() => {
    if (added.length === 0) return;
    setSeen((was) => (was.list === list ? { list, map: new Map([...was.map, ...added]) } : was));
  });
  const ordered = useMemo(
    () =>
      orderInbox(
        stableRows(rows, !!search.unread, firstSeen),
        search,
        (row) => firstSeen.get(row.id) ?? row.unread,
      ),
    [rows, search, firstSeen],
  );
  return useSteadyOrder(ordered, `inbox:${list}`, { memory: `inbox@${entry}` });
}

/** Where a row opens its case: its comment in History, else the requirement it is about. */
const caseSearchOf = (row: InboxRow): CaseSearch => {
  if (anchorOf(row)) return { tab: "history" };
  const requirement = requirementOf(row);
  return requirement ? { requirement } : {};
};

/**
 * The search with `patch` laid over it, less what is unset, so the address names only what is
 * chosen; of the search's own type, as the router reads it for this page.
 */
const patched = <S extends object>(prev: S, patch: InboxPatch): S =>
  Object.fromEntries(
    Object.entries({
      ...prev,
      // A document or Draft open beside one row closes as another is chosen.
      ...("group" in patch && patch.group !== (prev as InboxSearch).group
        ? { file: undefined, draft: undefined }
        : {}),
      ...patch,
    }).filter(([, value]) => value !== undefined),
  ) as S;

/**
 * The Inbox: the list, and from 1280 px the row chosen beside it, as Linear's. The address holds
 * the choice (`group`), which a click or a key that moves the cursor replaces; nothing is chosen
 * on arrival. A row chosen a moment is read; e or Backspace marks it Done, choosing the next row
 * first, with Undo; h snoozes it; u reads or unreads it; x, Shift with a press, and Cmd with A
 * select rows, which every one of these then acts on. Narrower, a row opens its case.
 */
export function InboxView({
  rows,
  search,
  more,
  hiddenByFilters = 0,
}: {
  rows: InboxRow[];
  search: InboxSearch;
  more: Pages;
  /** How many rows the filters leave out. */
  hiddenByFilters?: number;
}) {
  const wide = useWide();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const projects = useSuspenseQuery(projectList).data.items;
  const projectKeyMap = useMemo(() => projectKeys(projects), [projects]);
  const unread = useInboxBadge();
  const shown = useStableInbox(rows, search);
  const go = useCallback(
    (patch: InboxPatch) => void navigate({ to: ".", search: (prev) => patched(prev, patch) }),
    [navigate],
  );
  const choose = (row: InboxRow | undefined) =>
    navigate({
      to: ".",
      search: (prev) => patched(prev, { group: row?.id }),
      replace: true,
      resetScroll: false,
    });
  const { selected, chosen } = useChoice(shown, !!search.group, (row) => row.id === search.group);
  const [turn, setTurn] = useState<string | null>(null);
  const turned = useCallback(() => setTurn(null), []);
  const [announcement, setAnnouncement] = useState<string[]>([]);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [snoozing, setSnoozing] = useState<{ rows: InboxRow[] }>();
  const writes = useInboxWrites({
    stillOwed: useStillOwed(),
    onUndone: (keys) => {
      if (wide && keys[0])
        void navigate({
          to: ".",
          search: (prev) => patched(prev, { group: keys[0] }),
          replace: true,
        });
    },
  });
  const order = useMemo(() => shown.map((row) => row.id), [shown]);
  const nav = useListNavigation(
    order,
    wide
      ? (id) => {
          const row = shown.find((r) => r.id === id);
          if (row && row.id !== search.group) void choose(row);
          setTurn(id);
        }
      : undefined,
    more.isFetchingNextPage,
    {
      primary: true,
      onMove: wide ? (id) => void choose(shown.find((r) => r.id === id)) : undefined,
      at: wide ? selected?.id : undefined,
      selectable: true,
    },
  );
  const picked = nav.selection;
  usePrefetch(wide ? shown : [], selected, (row) => row.case);
  useDwellRead(wide ? selected : undefined, writes.read);

  /** What an action applies to: the rows selected, else the row chosen, else the cursor's. */
  const targets = (): InboxRow[] => {
    if (picked.ids.size) return shown.filter((row) => picked.ids.has(row.id));
    const one = wide ? selected : shown.find((row) => row.id === nav.active);
    return one ? [one] : [];
  };
  /** The rows leave: the next row is chosen first, as Linear's Delete moves on. */
  const leave = (gone: InboxRow[]) => {
    const ids = new Set(gone.map((row) => row.id));
    if (wide && search.group && ids.has(search.group)) void choose(nextRow(shown, ids));
    picked.clear();
  };
  const done = (gone = targets()) => {
    if (!gone.length) return;
    leave(gone);
    writes.done(gone);
  };
  const snooze = (until: Date, gone = targets()) => {
    if (!gone.length) return;
    leave(gone);
    writes.snooze(gone, until);
  };
  const toggleRead = (rows = targets()) => {
    if (!rows.length) return;
    if (rows.some((row) => row.unread)) writes.read(rows);
    else writes.unread(rows);
  };
  const held = () =>
    replicaOf(queryClient).store.collections.inbox.toArray.flatMap((h) =>
      h.data ? [h.data as InboxRow] : [],
    );
  const openSnooze = (rows = targets()) => {
    if (!rows.length) return;
    if (wide && rows.length === 1 && rows[0]?.id === selected?.id) setSnoozeOpen(true);
    else setSnoozing({ rows });
  };
  const mayUndo = useMayUndo();
  const any = shown.length > 0;
  useActions(
    inGroup("Inbox", [
      {
        id: "inbox-done",
        label: "Done",
        key: INBOX_KEYS.done,
        kind: "soft",
        enabled: any,
        run: () => done(),
      },
      {
        id: "inbox-done-back",
        label: "Done",
        key: INBOX_KEYS.doneBack,
        kind: "soft",
        enabled: any,
        run: () => done(),
      },
      {
        id: "inbox-undo",
        label: "Undo",
        key: INBOX_KEYS.undo,
        kind: "soft",
        enabled: mayUndo,
        disabledReason: mayUndo ? undefined : "Nothing to undo.",
        run: undoLatest,
      },
      {
        id: "inbox-read",
        label: "Mark as read or unread",
        key: INBOX_KEYS.read,
        kind: "soft",
        enabled: any,
        run: () => toggleRead(),
      },
      {
        id: "inbox-all-read",
        label: "Mark all as read",
        key: INBOX_KEYS.allRead,
        kind: "soft",
        run: () => writes.allRead(held()),
      },
      {
        id: "inbox-read-done",
        label: "Done for every read notice",
        key: INBOX_KEYS.readDone,
        kind: "soft",
        run: () => {
          const gone = shown.filter((row) => !row.unread && row.snoozed_until === null);
          leave(gone);
          writes.readDone(held());
        },
      },
      {
        id: "inbox-snooze",
        label: "Snooze",
        key: INBOX_KEYS.snooze,
        kind: "focus",
        opens: true,
        enabled: any,
        run: () => openSnooze(),
      },
      {
        id: "inbox-decide",
        label: "Go to the decision",
        key: INBOX_KEYS.decide,
        kind: "focus",
        element: () => document.getElementById(DECISION),
        run: focusDecision,
      },
      ...(wide && search.group ? [clearChoice(selected, choose, inboxRowId)] : []),
    ]),
  );

  const slugOf = (row: InboxRow) => projects.find((p) => p.id === row.case?.project_id)?.slug ?? "";
  const linkOf = (row: InboxRow): InboxRowLink =>
    !wide && isReminders(row)
      ? { to: "/work", onClick: () => writes.read([row]) }
      : wide || !row.case
        ? {
            to: ".",
            search: (prev) => patched(prev, { group: row.id }),
            replace: true,
            resetScroll: false,
          }
        : {
            to: "/projects/$projectSlug/cases/$caseId",
            params: { projectSlug: slugOf(row), caseId: row.case.id },
            search: { ...caseSearchOf(row), opened: "inbox" },
            ...(anchorOf(row) ? { hash: `comment-${anchorOf(row)}` } : {}),
            onClick: () => writes.read([row]),
          };
  const rowsFor = (row: InboxRow) =>
    picked.ids.has(row.id) ? shown.filter((r) => picked.ids.has(r.id)) : [row];
  const actionsOf = (row: InboxRow): Action[] => {
    const these = rowsFor(row);
    const many = these.length > 1 ? ` ${counted(these.length, "notice")}` : "";
    return [
      {
        id: "open",
        label: "Open",
        scope: "row",
        kind: "navigate",
        run: () => document.getElementById(inboxRowId(row.id))?.click(),
      },
      {
        id: "read",
        label: these.some((r) => r.unread) ? `Mark${many} as read` : `Mark${many} as unread`,
        key: { ...INBOX_KEYS.read, local: true },
        scope: "row",
        kind: "soft",
        run: () => toggleRead(these),
      },
      {
        id: "snooze",
        label: `Snooze${many}…`,
        key: { ...INBOX_KEYS.snooze, local: true },
        scope: "row",
        kind: "focus",
        run: () => setSnoozing({ rows: these }),
      },
      selectAction(row.id, picked),
      ...(row.case
        ? [
            copyLinkAction(
              `/projects/${slugOf(row)}/cases/${row.case.id}`,
              `Case ${row.case.number}`,
            ),
          ]
        : []),
      {
        id: "done",
        label: `Done${many}`,
        key: { ...INBOX_KEYS.done, local: true },
        scope: "row",
        kind: "soft",
        destructive: true,
        run: () => done(these),
      },
    ];
  };
  const onDecided = (result: CaseDetail) => {
    const id = selected && requirementOf(selected);
    const decided = result.evaluation.requirements.find((r) => r.id === id);
    setAnnouncement([decided?.explanation ?? result.evaluation.headline ?? ""]);
    // Only when the server says it marked the row Done does the row leave, so only then does the
    // Inbox say so with Undo (FB-1, review S3); a row it only read stays, and says nothing
    // (review R2-S4).
    if (selected?.case && "inbox" in result && result.inbox === "done")
      writes.decidedDone(selected);
  };

  return (
    <>
      <SplitView
        lines={announcement}
        paneKey={chosen?.id ?? "none"}
        list={
          <>
            <InboxHeader
              rows={rows}
              projects={projects}
              search={search}
              go={go}
              onAllRead={() => writes.allRead(held())}
              onReadDone={() => writes.readDone(held())}
              menuKeys={{ allRead: INBOX_KEYS.allRead, readDone: INBOX_KEYS.readDone }}
            />
            <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">
              <EmptyList shown={shown.length} more={more.hasNextPage} search={search} go={go} />
              <InboxList
                rows={shown}
                projectKeyMap={projectKeyMap}
                more={more}
                chosen={wide ? selected?.id : undefined}
                linkOf={linkOf}
                itemProps={nav.itemProps}
                runOf={(id) => selectionRun(picked.ids, order, id)}
                onExtend={(id) => picked.toggle(id, true)}
                actionsOf={actionsOf}
                onMore={nav.focusFirstLoaded}
              />
              <HiddenByFilters
                count={hiddenByFilters}
                shown={shown.length}
                noun={["notice", "notices"]}
                onClear={() => go(noFilters)}
              />
            </div>
          </>
        }
        pane={
          <InboxPane
            row={chosen}
            projects={projects}
            projectKeyMap={projectKeyMap}
            unread={unread}
            controls={{
              onDone: () => chosen && done([chosen]),
              onSnooze: (until) => chosen && snooze(until, [chosen]),
              onUnsnooze: () => chosen && writes.unsnooze([chosen]),
              snoozeOpen,
              onSnoozeOpenChange: setSnoozeOpen,
              keys: { done: INBOX_KEYS.done, snooze: INBOX_KEYS.snooze },
            }}
            focusTurn={turn !== null && turn === chosen?.id}
            onFocused={turned}
            onDecided={onDecided}
          />
        }
      />
      <WhenChooser
        purpose="snooze"
        open={snoozing !== undefined}
        anchor={() => {
          const [first] = snoozing?.rows ?? [];
          return first ? document.getElementById(inboxRowId(first.id)) : null;
        }}
        onOpenChange={(open) => {
          if (!open) setSnoozing(undefined);
        }}
        onChoose={(until) => snoozing && snooze(until, snoozing.rows)}
      />
    </>
  );
}

/**
 * What the list says when it shows nothing: no notices at all; none unread, with a way to show
 * them all; or none the filters keep, with a way to clear them.
 */
function EmptyList({
  shown,
  more,
  search,
  go,
}: {
  shown: number;
  more: boolean;
  search: InboxSearch;
  go: (patch: InboxPatch) => void;
}) {
  if (shown > 0 || more) return null;
  const action = (label: string, patch: InboxPatch) => (
    <Button variant="outline" size="sm" touch onClick={() => go(patch)}>
      {label}
    </Button>
  );
  const [title, button] = filtered(search)
    ? ["No matching notices", action("Clear filters", noFilters)]
    : search.unread
      ? ["No unread notices", action("Show all", { unread: undefined })]
      : ["No notices", <FirstSteps key="first" />];
  return (
    <div className="flex flex-1 p-6">
      <NotHere
        title={title}
        description={
          filtered(search) || search.unread
            ? undefined
            : "When someone asks you to decide, mentions you, replies, or returns a case to you, it arrives here."
        }
        action={button}
        level={2}
      />
    </div>
  );
}
