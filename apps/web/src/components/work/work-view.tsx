import type { AssignmentListItem, CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Announcement } from "@/components/announcement";
import {
  AssignmentList,
  type Selection,
  useWorkOrder,
  workRowId,
} from "@/components/assignment-list";
import { NotHere } from "@/components/empty-states";
import { HiddenByFilters } from "@/components/hidden-by-filters";
import type { Pages } from "@/components/show-more";
import { useWide } from "@/hooks/use-wide";
import { bind, ESCAPE_RANK, useActions } from "@/lib/actions";
import { caseOptions } from "@/lib/case";
import { focusShown } from "@/lib/focus";
import { projectKeys } from "@/lib/project-key";
import { projectList } from "@/lib/tables";
import {
  around,
  byRequirement,
  filtered,
  isSelected,
  nextAfter,
  selectionOf,
  validateWorkSearch,
  type WorkSearch,
} from "@/lib/work";
import { WorkPane } from "./work-pane";

/** A row as it was last shown chosen, and the order shown then. */
type Seen = { row: AssignmentListItem; before: AssignmentListItem[] };

/**
 * My work: the list, and from 1280 px the row chosen beside it (Linear's Inbox). The address holds
 * the choice, `case` and `requirement`, which a click or a key that moves the cursor replaces, so
 * Back leaves My work as it does today; nothing is chosen on arrival. Enter puts focus on the
 * chosen row's decision. Once the server confirms a decision there, the next row is chosen, focus
 * moves to it, and a status says the requirement's explanation and which row is next. A row chosen
 * that leaves the list by another's hand stays shown, with a notice and a way to the next.
 * Narrower, each row opens its case, as the list does alone.
 */
export function WorkView({
  rows,
  total,
  more,
  hiddenByFilters = 0,
}: {
  rows: AssignmentListItem[];
  /** How many wait on the reader, as the empty pane says. */
  total: number;
  more?: Pages;
  /** How many wait on the reader that the filters leave out. */
  hiddenByFilters?: number;
}) {
  const wide = useWide();
  const navigate = useNavigate();
  const projects = useSuspenseQuery(projectList).data.items;
  const projectKeyMap = useMemo(() => projectKeys(projects), [projects]);
  const search = useSearch({ strict: false, select: validateWorkSearch });
  const { order } = search;
  // The server filtered and ordered the rows; the order is held steady as they are read again.
  const shown = useWorkOrder(
    useMemo(() => byRequirement(rows), [rows]),
    order,
  );
  const { selected, chosen, following } = useChoice(shown, search);
  const [announcement, setAnnouncement] = useState<string[]>([]);
  const [turn, setTurn] = useState<string | null>(null);
  const turned = useCallback(() => setTurn(null), []);
  usePrefetch(wide ? shown : [], selected);

  const choose = (row: AssignmentListItem | undefined) =>
    navigate({
      to: ".",
      search: ({ case: _c, requirement: _r, file: _f, ...list }: WorkSearch) =>
        row ? { ...list, ...selectionOf(row) } : list,
      replace: true,
      resetScroll: false,
    });
  const goTo = async (row: AssignmentListItem | undefined) => {
    await choose(row);
    focusShown(row ? document.getElementById(workRowId(row.id)) : null);
  };
  const selection: Selection = {
    selected: selected?.id,
    onMove: (id) => {
      const row = shown.find((r) => r.id === id);
      if (row || search.case) void choose(row);
    },
    onOpen: (id) => {
      const row = shown.find((r) => r.id === id);
      if (!row) return document.getElementById(workRowId(id))?.click();
      if (!isSelected(row, search)) void choose(row);
      setTurn(row.id);
    },
  };
  const onDecided = (result: CaseDetail) => {
    const decided = result.evaluation.requirements.find((r) => r.id === chosen?.requirement_id);
    setAnnouncement([
      decided?.explanation ?? "",
      following
        ? `Next: Case ${following.case_number}, ${following.requirement_name}`
        : "Nothing else is waiting on you.",
    ]);
    void goTo(following);
  };
  // Escape lets the row chosen go, once focus has left its pane, and leaves focus on the row.
  useActions(
    wide && search.case
      ? [
          {
            id: "clear-choice",
            label: "Let the row chosen go",
            key: bind("Escape"),
            rank: ESCAPE_RANK.chosen,
            scope: "page",
            kind: "focus",
            run: async () => {
              const row = selected;
              await choose(undefined);
              focusShown(row ? document.getElementById(workRowId(row.id)) : null);
            },
          },
        ]
      : [],
  );
  const split = rows.length > 0 || search.case !== undefined;
  const clearFilters = () =>
    void navigate({
      to: ".",
      search: ({ due: _d, ask: _a, project: _p, process: _pr, ...rest }: WorkSearch) => rest,
    });
  const slugOf = (row: AssignmentListItem) =>
    projects.find((p) => p.id === row.project_id)?.slug ?? "";

  return (
    <div className="flex flex-col md:min-h-0 md:flex-1 xl:flex-row xl:overflow-hidden">
      {/* Outside both columns, so it speaks while either is hidden. */}
      <Announcement lines={announcement} />
      <div
        className={cn(
          "flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto",
          split && "xl:w-list xl:flex-none xl:border-r",
        )}
      >
        {rows.length === 0 && filtered(search) ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-sm">
            <p className="text-muted-foreground">No work matches these filters.</p>
            <Button variant="outline" size="sm" touch onClick={clearFilters}>
              Clear filters
            </Button>
          </div>
        ) : (
          rows.length === 0 && (
            <div className="flex flex-1 p-6">
              <NotHere
                title="Nothing is waiting on you"
                description="When a case needs you to decide or add something, it appears here."
                level={2}
              />
            </div>
          )
        )}
        <AssignmentList
          rows={shown}
          more={more}
          grouped={!order}
          selection={wide ? selection : undefined}
        />
        <HiddenByFilters
          count={hiddenByFilters}
          shown={rows.length}
          noun={["assignment", "assignments"]}
          onClear={clearFilters}
        />
      </div>
      {split && (
        // Keyed by the row, so a row newly chosen opens at its own top, not where the last was scrolled.
        <div
          key={chosen?.id ?? "none"}
          className="max-xl:hidden xl:flex xl:min-w-0 xl:flex-1 xl:flex-col xl:overflow-y-auto"
        >
          <WorkPane
            chosen={
              chosen && {
                row: chosen,
                projectSlug: slugOf(chosen),
                project: projectKeyMap.get(chosen.project_id),
                gone: !selected,
              }
            }
            missing={search.case !== undefined && !chosen}
            onNext={following && (() => void goTo(following))}
            onDecided={onDecided}
            onClose={() => focusShown(chosen && document.getElementById(workRowId(chosen.id)))}
            waiting={total}
            focusTurn={turn !== null && turn === chosen?.id}
            onFocused={turned}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The row `search` chooses: `selected` while the list shows it, and `chosen` as it was last shown
 * once it leaves; and the row `following` it, the next to go to, in the order shown while it was
 * there, else the first row.
 */
function useChoice(shown: AssignmentListItem[], search: WorkSearch) {
  const selected = search.case ? shown.find((row) => isSelected(row, search)) : undefined;
  const seen = useRef<Seen | undefined>(undefined);
  useEffect(() => {
    if (selected) seen.current = { row: selected, before: shown };
  });
  const last = selected ? { row: selected, before: shown } : seen.current;
  const kept = last && isSelected(last.row, search) ? last : undefined;
  const chosen = kept?.row;
  return { selected, chosen, following: nextAfter(kept?.before ?? [], chosen?.id ?? "", shown) };
}

/**
 * Reads ahead the cases of the rows within two of the one chosen, or of the first rows while none
 * is, so a key that moves the choice shows its case at once; each is read once a minute at most.
 */
function usePrefetch(rows: AssignmentListItem[], selected: AssignmentListItem | undefined) {
  const queryClient = useQueryClient();
  useEffect(() => {
    for (const row of around(rows, selected ? rows.indexOf(selected) : 0))
      void queryClient.prefetchQuery(caseOptions(row.project_id, row.case_id));
  });
}
