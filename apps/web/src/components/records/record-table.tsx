import type { CaseListItem } from "@ofrecord/schemas";
import type { AttributeTypeName } from "@ofrecord/schemas/lists";
import { Button } from "@ofrecord/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@ofrecord/ui/components/dropdown-menu";
import { cn } from "@ofrecord/ui/lib/utils";
import { Link } from "@tanstack/react-router";
import { ArrowDownIcon, ArrowUpIcon, EyeOffIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { typeIcons } from "@/components/attribute-types";
import { rowLink } from "@/components/list-rows";
import { RowCheckbox } from "@/components/selection/row-checkbox";
import { Overdue } from "@/components/status";
import { textLink } from "@/components/tab-link";
import type { RowSelection, useListNavigation } from "@/hooks/use-list-navigation";
import { useMedium } from "@/hooks/use-medium";
import { caseStateLabels, countedNames } from "@/lib/format";
import { columnKey, ordersBy, type RecordDisplay } from "@/lib/record-display";
import type { RecordListPlace } from "@/lib/record-steps";
import type { Attribute, RecordRow } from "@/lib/tables";
import { ValueFlaw } from "./value-flaw";

/** A reference value's link, by the record holding it, then the Attribute's key (`links`). */
export type Links = Map<string, Map<string, { record_id: string; object_slug: string }>>;

/** The links a read answers beside its rows, by record and then by key. */
export function linksOf(
  links: readonly {
    record_id: string;
    slug: string;
    reference: { record_id: string; object_slug: string };
  }[],
): Links {
  const by: Links = new Map();
  for (const l of links) {
    const of = by.get(l.record_id) ?? new Map();
    of.set(l.slug, l.reference);
    by.set(l.record_id, of);
  }
  return by;
}

/** The case a records list shows beside a record (`list-records` with `cases`). */
export interface ShownCase {
  case: CaseListItem;
  project_slug: string;
  more: number;
}

const rightAligned = new Set(["number", "rating", "currency"]);

/** A record's link from the list, which keeps the list for stepping through (OR-8). */
const recordLink = (
  projectSlug: string,
  objectSlug: string,
  recordId: string,
  place: RecordListPlace | undefined,
) =>
  ({
    to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
    params: { projectSlug, objectSlug, recordId },
    ...(place ? { state: { recordList: place } } : {}),
  }) as const;

type ItemProps = ReturnType<ReturnType<typeof useListNavigation>["itemProps"]>;

export interface RecordTableProps {
  /** The Object's singular and plural names: "Party", "Parties". */
  names: { one: string; many: string };
  projectSlug: string;
  objectSlug: string;
  rows: RecordRow[];
  /** The Attribute columns shown beside the name, in order. */
  columns: Attribute[];
  /** The Attribute that names each record, whose header orders by the name. */
  naming: Attribute | undefined;
  display: RecordDisplay;
  onDisplay: (change: Partial<RecordDisplay>) => void;
  /** Present when the Object's records are the subject of cases: the case shown beside each. */
  cases?: Map<string, ShownCase> | undefined;
  total: number | null;
  /** The record each reference value names, by the record holding it and the Attribute's key. */
  links?: Links | undefined;
  itemProps: (id: string) => ItemProps;
  /** Opens a record, as a press on its row anywhere but a link does. */
  onOpen: (id: string) => void;
  /** The list, which a record opened from it keeps, to step through (OR-8). */
  place?: RecordListPlace | undefined;
  /** The records picked, each row's checkbox, X and Shift as the case list's (RL-7). */
  selection?: RowSelection | undefined;
}

/**
 * An Object's Records as a table, as Attio's table view and Notion's database show them: a header
 * held at the top with each column's name and type, whose menu orders by it or hides it (the
 * reader's own display); 36 px rows, the name first and held at the left, the row's link and the
 * keys' target, a press anywhere on the row opening it; the case beside each record when the
 * Object's records are the subject of cases; and the count at the foot. Below 768 px each record
 * is two lines: its name, then its case or first values.
 */
export function RecordTable(props: RecordTableProps) {
  const medium = useMedium();
  return medium ? <Table {...props} /> : <Rows {...props} />;
}

function Table({
  names,
  projectSlug,
  objectSlug,
  rows,
  columns,
  naming,
  display,
  onDisplay,
  cases,
  links,
  total,
  itemProps,
  onOpen,
  place,
  selection,
}: RecordTableProps) {
  const sortedBy = (a: Attribute) =>
    display.sort === "attribute" && display.sort_attribute === columnKey(a)
      ? display.direction
      : undefined;
  // The Name column orders by its Attribute, which the server reads as the name each record
  // shows, whichever value gave it (S6).
  const byName = naming ? sortedBy(naming) : undefined;
  const header = (a: Attribute | undefined, label: string, hidable: boolean) => (
    <HeaderMenu
      label={label}
      icon={a ? typeIcons[a.type as AttributeTypeName] : undefined}
      sorted={a ? sortedBy(a) : undefined}
      onSort={
        a && ordersBy(a)
          ? (direction) => onDisplay({ sort: "attribute", sort_attribute: columnKey(a), direction })
          : undefined
      }
      onHide={
        hidable && a
          ? () => onDisplay({ columns: display.columns.filter((c) => c !== columnKey(a)) })
          : undefined
      }
      align={a && rightAligned.has(a.type) ? "right" : "left"}
    />
  );
  return (
    // The row standard (VS-1, VS-2): each row 44 px, its name 13 px at 500 and its cells 13 px.
    <table aria-label={names.many} className="w-full border-collapse text-row">
      <thead className="sticky top-0 z-20 bg-background">
        <tr>
          <th
            scope="col"
            aria-sort={ariaSort(byName)}
            className={cn(cellClass, nameCell, "z-30 bg-background p-0")}
          >
            {header(naming, naming?.name ?? "Name", false)}
          </th>
          {cases && (
            <th scope="col" className={cn(cellClass, "min-w-md p-0")}>
              <span className="flex h-9 items-center px-3 font-medium text-muted-foreground">
                Case
              </span>
            </th>
          )}
          {columns.map((a) => (
            <th
              key={a.id}
              scope="col"
              aria-sort={ariaSort(sortedBy(a))}
              className={cn(cellClass, "min-w-40 p-0")}
            >
              {header(a, a.name, true)}
            </th>
          ))}
          {/* The rest of the width, so the last column keeps its own. */}
          <th aria-hidden className="w-full border-b" />
        </tr>
      </thead>
      <tbody>
        {rows.map((record, index) => (
          // A press anywhere on the row opens it, as on Attio's and Linear's lists; the keys reach
          // the row's link, its name.
          <tr
            key={record.id}
            data-selected={selection?.ids.has(record.id) || undefined}
            className="group group/row cursor-pointer data-selected:[&>*]:bg-brand/8"
            onClick={(event) => {
              // A press on a link, a control, or the row's checkbox is its own, not the row's.
              const target = event.target as Element;
              if (!target.closest("a, button, label") && !inRowCheckbox(target)) onOpen(record.id);
            }}
          >
            <th
              scope="row"
              className={cn(
                cellClass,
                nameCell,
                "bg-background p-0 font-normal",
                selection && "relative",
              )}
            >
              {selection && (
                <PickBox
                  record={record}
                  name={names.one}
                  selection={selection}
                  tabIndex={itemProps(record.id).tabIndex}
                  className="absolute inset-y-0 left-1 z-10 w-6"
                />
              )}
              <Link
                {...recordLink(projectSlug, objectSlug, record.id, place && { ...place, index })}
                {...itemProps(record.id)}
                className={cn(
                  rowLink,
                  "flex h-[43px] items-center truncate px-3 font-medium",
                  selection && "pl-8",
                )}
                // The whole name, where the column cuts a long one.
                title={record.title ?? names.one}
                data-row-title
              >
                {record.title ?? names.one}
              </Link>
            </th>
            {cases && (
              <td className={cn(cellClass, "min-w-md max-w-xl px-3 py-1.5")}>
                <CaseCell shown={cases.get(record.id)} />
              </td>
            )}
            {columns.map((a) => (
              <td
                key={a.id}
                className={cn(
                  cellClass,
                  "max-w-64 truncate px-3",
                  rightAligned.has(a.type) && "text-right tabular-nums",
                )}
              >
                <Value
                  record={record}
                  attribute={a}
                  projectSlug={projectSlug}
                  link={links?.get(record.id)?.get(a.slug)}
                />
              </td>
            ))}
            <td className="border-b group-hover:bg-muted/50" />
          </tr>
        ))}
      </tbody>
      {total !== null && (
        <tfoot>
          <tr>
            <td
              colSpan={columns.length + (cases ? 3 : 2)}
              className="h-9 px-3 text-muted-foreground tabular-nums"
            >
              {countedNames(total, names)}
            </td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}

/**
 * Every cell's line and its hover, the row's tint under the pointer and on the keys' row; 43 px
 * and its rule, so a row is the row standard's 44 (VS-1).
 */
const cellClass =
  "h-[43px] border-r border-b text-left align-middle group-hover:bg-muted/50 group-has-[[data-active]]:bg-muted/50";
const nameCell = "sticky left-0 z-10 w-64 max-w-64 min-w-56";

/** A sorted header's `aria-sort`, so a screen reader hears which column orders the list. */
const ariaSort = (sorted: "asc" | "desc" | undefined) =>
  sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined;

/** "34 purchase requests", "1 party". */

/** One value as the server words it, a reference a link to the record it names. */
function Value({
  record,
  attribute,
  projectSlug,
  link,
}: {
  record: RecordRow;
  attribute: Attribute;
  projectSlug: string;
  link: { record_id: string; object_slug: string } | undefined;
}) {
  const fact = record.facts.find((f) => f.slug === attribute.slug);
  if (!fact) return null;
  return link ? (
    <RecordLink reference={link} projectSlug={projectSlug}>
      {fact.text}
    </RecordLink>
  ) : (
    <>
      <span title={fact.text}>{fact.text}</span>{" "}
      <ValueFlaw type={attribute.type} value={record.values[attribute.slug]} compact />
    </>
  );
}

/** A link to the record a reference names, on its own Object's page in this Project. */
export function RecordLink({
  reference,
  projectSlug,
  className,
  children,
}: {
  reference: { record_id: string; object_slug: string };
  projectSlug: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      to="/projects/$projectSlug/objects/$objectSlug/records/$recordId"
      params={{ projectSlug, objectSlug: reference.object_slug, recordId: reference.record_id }}
      className={cn(textLink, className)}
    >
      {children}
    </Link>
  );
}

/**
 * Where a record's case stands (product principle 1): its number, the first open requirement with
 * whom it waits on and its deadline, else its stage, or how it ended; "+2" when it has more.
 */
function CaseCell({ shown }: { shown: ShownCase | undefined }) {
  if (!shown) return null;
  const { case: row, project_slug, more } = shown;
  const [first] = row.summary.open_requirements;
  const separator = (
    <>
      <span aria-hidden> · </span>
      <span className="sr-only">, </span>
    </>
  );
  // One line that wraps where narrow, whom it waits on in the engine's short form (wave 7, CL-5).
  return (
    <span className="text-muted-foreground">
      <Link
        to="/projects/$projectSlug/cases/$caseId"
        params={{ projectSlug: project_slug, caseId: row.id }}
        className={cn(textLink, "text-foreground tabular-nums")}
      >
        Case {row.number}
      </Link>
      {separator}
      {row.final_state ? (
        caseStateLabels[row.final_state]
      ) : first ? (
        <>
          <span className="text-foreground">{first.name}</span>
          {separator}
          {/* The engine's short form, as a case row draws it; a screen reader hears the sentence. */}
          <span aria-hidden>{first.waiting_on_short}</span>
          <span className="sr-only">{first.waiting_on}</span>
          {first.no_one_able_reason && (
            <span className="sr-only">. {first.no_one_able_reason}</span>
          )}
          {first.due_text && (
            <>
              {separator}
              {first.overdue ? <Overdue day={first.due_short} /> : first.due_text}
            </>
          )}
        </>
      ) : (
        row.summary.active_stages.map((s) => s.name).join(", ")
      )}
      {more > 0 && (
        <>
          {separator}
          <span className="tabular-nums">
            +{more}
            <span className="sr-only"> more {more === 1 ? "case" : "cases"}</span>
          </span>
        </>
      )}
    </span>
  );
}

/** A column's header: its type's icon and name, whose menu orders by it either way or hides it. */
function HeaderMenu({
  label,
  icon: Icon,
  sorted,
  onSort,
  onHide,
  align,
}: {
  label: string;
  icon: LucideIcon | undefined;
  sorted: "asc" | "desc" | undefined;
  onSort: ((direction: "asc" | "desc") => void) | undefined;
  onHide: (() => void) | undefined;
  align: "left" | "right";
}) {
  const Arrow = sorted === "desc" ? ArrowDownIcon : ArrowUpIcon;
  const content = (
    <>
      {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
      <span className="truncate">{label}</span>
      {sorted && (
        <Arrow
          role="img"
          aria-label={sorted === "asc" ? "ascending" : "descending"}
          className="size-3.5 shrink-0 text-foreground"
        />
      )}
    </>
  );
  const shape = cn(
    "flex h-9 w-full items-center justify-start gap-1.5 rounded-none px-3 font-medium text-muted-foreground",
    align === "right" && "flex-row-reverse",
  );
  if (!onSort && !onHide) return <span className={shape}>{content}</span>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" className={shape} />}>
        {content}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        {onSort && (
          <>
            <DropdownMenuItem onClick={() => onSort("asc")}>
              <ArrowUpIcon aria-hidden />
              Sort ascending
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onSort("desc")}>
              <ArrowDownIcon aria-hidden />
              Sort descending
            </DropdownMenuItem>
          </>
        )}
        {onHide && (
          <DropdownMenuItem onClick={onHide}>
            <EyeOffIcon aria-hidden />
            Hide column
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Below 768 px: each record two lines, its name, then its case or its first values. */
function Rows({
  names,
  projectSlug,
  objectSlug,
  rows,
  columns,
  cases,
  total,
  itemProps,
  place,
  selection,
}: RecordTableProps) {
  return (
    <div className="flex flex-col">
      <ul aria-label={names.many} className="flex flex-col divide-y border-y">
        {rows.map((record, index) => {
          const shown = cases?.get(record.id);
          const facts = columns
            .flatMap((a) => record.facts.find((f) => f.slug === a.slug) ?? [])
            .slice(0, 2);
          return (
            <li
              key={record.id}
              data-selected={selection?.ids.has(record.id) || undefined}
              className="group/row relative flex items-stretch data-selected:bg-brand/8"
            >
              {selection && (
                <PickBox
                  record={record}
                  name={names.one}
                  selection={selection}
                  tabIndex={itemProps(record.id).tabIndex}
                  className="order-first"
                />
              )}
              <div className="flex min-w-0 flex-1 flex-col">
                <Link
                  {...recordLink(projectSlug, objectSlug, record.id, place && { ...place, index })}
                  {...itemProps(record.id)}
                  className={cn(
                    rowLink,
                    "flex min-h-11 flex-col justify-center gap-0.5 py-2",
                    shown && "justify-end pb-0.5",
                  )}
                >
                  <span data-row-title className="text-base font-medium break-words">
                    {record.title ?? names.one}
                  </span>
                  {!shown && facts.length > 0 && (
                    <span className="truncate text-xs text-muted-foreground">
                      {facts.map((f) => f.text).join(" · ")}
                    </span>
                  )}
                </Link>
                {shown && (
                  <span className="block px-4 pb-2 text-xs leading-5">
                    <CaseCell shown={shown} />
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {total !== null && (
        <p className="px-4 pt-3 text-muted-foreground tabular-nums">{countedNames(total, names)}</p>
      )}
    </div>
  );
}

/** Whether a press landed in a row's checkbox, which picks the row rather than opening it. */
const inRowCheckbox = (target: Element | null): boolean =>
  !!target &&
  target.tagName !== "TR" &&
  (target.getAttribute("data-slot") === "row-checkbox" || inRowCheckbox(target.parentElement));

/** A record's checkbox in the list, as a case row's (RL-7): Shift with a press picks the run to it. */
function PickBox({
  record,
  name,
  selection,
  tabIndex,
  className,
}: {
  record: RecordRow;
  name: string;
  selection: RowSelection;
  tabIndex: number | undefined;
  className: string;
}) {
  return (
    <RowCheckbox
      label={`Select ${record.title ?? name}`}
      checked={selection.ids.has(record.id)}
      selecting={selection.ids.size > 0}
      tabIndex={tabIndex}
      onToggle={(range) => selection.toggle(record.id, range)}
      className={className}
    />
  );
}
