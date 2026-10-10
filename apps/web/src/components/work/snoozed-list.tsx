import type { AssignmentListItem } from "@ofrecord/schemas";
import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import { caseTarget, projectName, workRowId } from "@/components/assignment-list";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { ListGroup, rowLine } from "@/components/list-rows";
import { RowMenu } from "@/components/row-menu";
import { RowCheckbox, selectAction } from "@/components/selection/row-checkbox";
import { type Pages, ShowMore } from "@/components/show-more";
import { type RowSelection, useListNavigation } from "@/hooks/use-list-navigation";
import { inGroup, useActions } from "@/lib/actions";
import { usePendingIndicator } from "@/lib/pending";
import { formatSnoozeTime, useSnooze } from "@/lib/snooze";
import { type Project, projectList } from "@/lib/tables";
import { nextAfter } from "@/lib/work";
import { snoozeKeys } from "./snooze-menu";
import { WorkSelection } from "./work-selection";

/** The id of the Unsnooze control on a snoozed row. */
const unsnoozeId = (id: string) => `unsnooze-${id}`;

/**
 * My work's Snoozed view: the reader's snoozed assignments, by deadline, each with its case, what
 * it asks, and when it comes back by the reader's clock, and Unsnooze, which Shift with H presses
 * on the current row. A row leaves once the server answers, the reader is told it is back, and
 * focus moves to the next row. j and k, or the arrows, move through the rows; Enter opens a case.
 */
export function SnoozedList({ rows, more }: { rows: AssignmentListItem[]; more?: Pages }) {
  const projects = useSuspenseQuery(projectList).data.items;
  const router = useRouter();
  const {
    itemProps,
    focusFirstLoaded,
    selection: picked,
  } = useListNavigation(
    rows.map((row) => row.id),
    undefined,
    more?.isFetchingNextPage,
    { primary: true, selectable: true },
  );
  useActions(
    useMemo(
      () =>
        inGroup(
          "Snoozed",
          rows.map((row) => ({
            id: `unsnooze:${row.id}`,
            label: `Unsnooze Case ${row.case_number}`,
            detail: row.case_title,
            hint: snoozeKeys.unsnooze,
            keywords: ["snoozed", "back", row.requirement_name],
            kind: "soft" as const,
            run: () => document.getElementById(unsnoozeId(row.id))?.click(),
          })),
        ),
      [rows],
    ),
  );
  return (
    <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto">
      {rows.length === 0 ? (
        <div className="flex flex-1 p-6">
          <NotHere
            title="Nothing is snoozed"
            description="Press H on a row of My work to hide it until later. It comes back sooner if it is overdue."
            level={2}
          />
        </div>
      ) : (
        <section aria-label="Snoozed">
          <ListGroup name="Snoozed" titled={false}>
            {rows.map((row) => (
              <SnoozedRow
                key={row.id}
                row={row}
                projects={projects}
                item={itemProps(row.id)}
                picked={picked}
                onBack={() => {
                  const next = nextAfter(rows, row.id);
                  if (next) document.getElementById(workRowId(next.id))?.focus();
                }}
              />
            ))}
          </ListGroup>
          <ShowMore pages={more} onMore={focusFirstLoaded} variant="ghost" />
        </section>
      )}
      <WorkSelection
        rows={rows}
        selection={picked}
        snoozed
        hrefOf={(row) =>
          router.buildLocation(caseTarget(projects, row, { requirement: row.requirement_id })).href
        }
      />
    </div>
  );
}

/** A snoozed row: its case, what it asks, when it comes back, and Unsnooze after it. */
function SnoozedRow({
  row,
  projects,
  item,
  picked,
  onBack,
}: {
  row: AssignmentListItem;
  projects: Project[];
  item: ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;
  picked: RowSelection;
  onBack: () => void;
}) {
  const snooze = useSnooze(row);
  const spinner = usePendingIndicator(snooze.pending);
  const unsnooze = () => {
    if (snooze.pending) return;
    snooze.unsnooze().then(onBack, () => undefined);
  };
  // Shift with H on the list's current row, as the help lists it.
  useActions([
    {
      id: "unsnooze",
      label: "Unsnooze",
      key: snoozeKeys.unsnooze,
      scope: "row",
      rank: 1,
      kind: "soft",
      element: () => document.getElementById(unsnoozeId(row.id)),
      run: unsnooze,
    },
  ]);
  const project = projectName(projects, row);
  const until = row.snoozed_until;
  return (
    <RowMenu
      label={`Case ${row.case_number}`}
      actions={[selectAction(row.id, picked)]}
      render={
        <li
          data-active={item["data-active"]}
          className="group/row relative flex flex-wrap items-center"
        />
      }
    >
      <Link
        {...caseTarget(projects, row, { requirement: row.requirement_id })}
        {...item}
        id={workRowId(row.id)}
        className={cn(
          rowLine,
          "min-w-0 flex-1 flex-wrap gap-y-0.5 group-hover/row:bg-muted/50 max-md:gap-x-2 md:flex-nowrap md:pl-10",
        )}
      >
        <span className="w-20 shrink-0 text-muted-foreground tabular-nums max-md:w-auto">
          Case {row.case_number}
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="min-w-0 truncate font-medium">{row.case_title}</span>
          {project && <span className="shrink-0 text-muted-foreground">{project}</span>}
        </span>
        <span className="min-w-0 truncate text-muted-foreground max-md:basis-full md:w-48 md:shrink-0">
          {row.ask ?? row.requirement_name}
        </span>
        {until && (
          <time
            dateTime={until}
            className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums"
          >
            Until {formatSnoozeTime(until)}
          </time>
        )}
      </Link>
      <RowCheckbox
        label={`Select Case ${row.case_number}, ${row.requirement_name}`}
        checked={picked.ids.has(row.id)}
        selecting={picked.ids.size > 0}
        tabIndex={item.tabIndex}
        onToggle={(range) => picked.toggle(row.id, range)}
        className="max-md:order-first md:absolute md:inset-y-0 md:left-1 md:z-10 md:w-6"
      />
      <div className="flex shrink-0 items-center pr-3 max-md:pl-1">
        <Button
          id={unsnoozeId(row.id)}
          variant="ghost"
          size="xs"
          touch
          tabIndex={item.tabIndex}
          aria-keyshortcuts={snoozeKeys.unsnooze.aria}
          aria-busy={snooze.pending || undefined}
          onClick={unsnooze}
        >
          {spinner ? "Sending" : "Unsnooze"}
        </Button>
      </div>
      {snooze.error && (
        <div className="basis-full px-4 pb-2">
          <ErrorMessage error={snooze.error} />
        </div>
      )}
    </RowMenu>
  );
}
