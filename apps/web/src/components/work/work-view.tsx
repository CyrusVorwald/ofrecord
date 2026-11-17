import type { AssignmentListItem, CaseDetail } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import {
  AssignmentList,
  type Selection,
  useWorkOrder,
  workRowId,
} from "@/components/assignment-list";
import { FirstSteps, NotHere } from "@/components/empty-states";
import { HiddenByFilters } from "@/components/hidden-by-filters";
import type { Pages } from "@/components/show-more";
import { clearChoice, SplitView, useChoice, usePrefetch } from "@/components/split-view";
import { useWide } from "@/hooks/use-wide";
import { useActions } from "@/lib/actions";
import { focusShown } from "@/lib/focus";
import { nextRow } from "@/lib/next-row";
import { projectKeys } from "@/lib/project-key";
import { projectList } from "@/lib/tables";
import {
  byRequirement,
  filtered,
  heldInPlace,
  isSelected,
  noFilters,
  patched,
  selectionOf,
  validateWorkSearch,
  type WorkSearch,
} from "@/lib/work";
import { WorkPane } from "./work-pane";

/**
 * The row being read that another's hand took from the list, which stays where it was, the cursor on
 * it, until the reader moves on (exploratory X-S2), and the rows listed with it.
 */
function useHeld<T extends { id: string }>(
  shown: T[],
  chosen: T | undefined,
  selected: T | undefined,
  before: T[],
) {
  const held = chosen && !selected ? chosen : undefined;
  const listed = useMemo(
    () => (held ? heldInPlace(shown, held, before) : shown),
    [shown, held, before],
  );
  return { held, listed };
}

/** The turn the pane makes once `id` shows: to the decision when D asked, else to the requirement. */
const turnOn = (turn: { id: string; decide: boolean } | null, id: string | undefined) =>
  turn !== null && turn.id === id && (turn.decide ? ("decide" as const) : true);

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
  above,
  below,
  seenAt,
}: {
  rows: AssignmentListItem[];
  /** How many wait on the reader, as the empty pane says. */
  total: number;
  more?: Pages;
  /** How many wait on the reader that the filters leave out. */
  hiddenByFilters?: number;
  /** What the list shows first: the reader's Drafts (wave 5). */
  above?: ReactNode;
  /** What the list shows last, while no filter is set: what the reader returned (wave 7). */
  below?: ReactNode;
  /** When the reader last looked at My work, before this visit (wave 7). */
  seenAt?: string | null | undefined;
}) {
  const wide = useWide();
  const navigate = useNavigate();
  const projects = useSuspenseQuery(projectList).data.items;
  const projectKeyMap = useMemo(() => projectKeys(projects), [projects]);
  const search = useSearch({ strict: false, select: validateWorkSearch });
  const { order, grouping } = search;
  // The server filtered and ordered the rows; the order is held steady as they are read again.
  const shown = useWorkOrder(
    useMemo(() => byRequirement(rows), [rows]),
    order,
    grouping,
  );
  const { selected, chosen, before } = useChoice(shown, !!search.case, (row) =>
    isSelected(row, search),
  );
  const following = nextRow(before, new Set([chosen?.id ?? ""]), shown);
  const { held, listed } = useHeld(shown, chosen, selected, before);
  const [announcement, setAnnouncement] = useState<string[]>([]);
  // The row an Enter or D opened, and whether D asked for its decision.
  const [turn, setTurn] = useState<{ id: string; decide: boolean } | null>(null);
  const turned = useCallback(() => setTurn(null), []);
  // The row My work moved on to by itself after a decision, whose Outcomes need fresh intent.
  const [advanced, setAdvanced] = useState<string | null>(null);
  usePrefetch(wide ? shown : [], selected, (row) => ({
    project_id: row.project_id,
    id: row.case_id,
  }));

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
    selected: selected?.id ?? held?.id,
    onMove: (id) => {
      const row = listed.find((r) => r.id === id);
      if (row || search.case) void choose(row);
    },
    onOpen: (id, decide = false) => {
      const row = shown.find((r) => r.id === id);
      if (!row) return document.getElementById(workRowId(id))?.click();
      if (!isSelected(row, search)) void choose(row);
      setTurn({ id: row.id, decide });
    },
  };
  const onDecided = (result: CaseDetail) => {
    const decided = result.evaluation.requirements.find((r) => r.id === chosen?.requirement_id);
    setAnnouncement([
      decided?.explanation ?? "",
      following
        ? `Next: Case ${following.case_number}, ${following.case_title}, ${following.requirement_name}`
        : "Nothing else is waiting on you.",
    ]);
    setAdvanced(following?.id ?? null);
    void goTo(following);
  };
  useActions(wide && search.case ? [clearChoice(selected, choose, workRowId)] : []);
  const split = rows.length > 0 || search.case !== undefined;
  const clearFilters = () =>
    void navigate({
      to: ".",
      search: (search: WorkSearch) => patched(search, noFilters),
    });
  const slugOf = (row: AssignmentListItem) =>
    projects.find((p) => p.id === row.project_id)?.slug ?? "";

  return (
    <SplitView
      lines={announcement}
      split={split}
      paneKey={chosen?.id ?? "none"}
      list={
        <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">
          {above}
          {rows.length === 0 && (
            <div className="flex flex-1 p-6">
              {filtered(search) ? (
                <NotHere
                  title="No work matches these filters."
                  action={
                    <Button variant="outline" size="sm" touch onClick={clearFilters}>
                      Clear filters
                    </Button>
                  }
                  level={2}
                />
              ) : (
                <NotHere
                  title="Nothing is waiting on you"
                  description="When a case needs you to decide or add something, it appears here, with its deadline."
                  action={<FirstSteps />}
                  level={2}
                />
              )}
            </div>
          )}
          <AssignmentList
            rows={listed}
            held={held?.id}
            more={more}
            grouped={!order}
            grouping={grouping}
            seenAt={seenAt}
            selection={wide ? selection : undefined}
          />
          <HiddenByFilters
            count={hiddenByFilters}
            shown={rows.length}
            noun={["assignment", "assignments"]}
            onClear={clearFilters}
          />
          {!filtered(search) && below}
        </div>
      }
      pane={
        <WorkPane
          chosen={
            chosen && {
              row: chosen,
              projectSlug: slugOf(chosen),
              project: projectKeyMap.get(chosen.project_id),
              gone: !selected,
              arrived: chosen.id === advanced,
            }
          }
          missing={search.case !== undefined && !chosen}
          onNext={following && (() => void goTo(following))}
          onDecided={onDecided}
          onClose={() => focusShown(chosen && document.getElementById(workRowId(chosen.id)))}
          waiting={total}
          focusTurn={turnOn(turn, chosen?.id)}
          onFocused={turned}
        />
      }
    />
  );
}
