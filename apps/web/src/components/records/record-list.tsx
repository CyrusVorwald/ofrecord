import { Button, buttonVariants } from "@ofrecord/ui/components/button";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { PlusIcon, UploadIcon } from "lucide-react";
import { type ReactNode, useState } from "react";
import { NotHere } from "@/components/empty-states";
import { Pending } from "@/components/error-message";
import { FormDialog } from "@/components/form-dialog";
import { recordViews } from "@/components/objects/object-route";
import { type Crumb, PageHeader } from "@/components/shell/page-header";
import { ShowMore } from "@/components/show-more";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { useSteadyOrder } from "@/hooks/use-steady-order";
import { inGroup, useActions } from "@/lib/actions";
import type { Input } from "@/lib/api";
import { useKeyedDisplay, useSetDefault } from "@/lib/display";
import { focusShown } from "@/lib/focus";
import { grouped, noun } from "@/lib/format";
import { deliverExport } from "@/lib/list-export";
import { useHeld } from "@/lib/pending";
import { addressOf, type ObjectSearch, shownFilter } from "@/lib/record-address";
import {
  columnKey,
  namingAttribute,
  type RecordDisplay,
  recordDefinition,
  recordListKey,
  recordViewDisplay,
  shownColumns,
} from "@/lib/record-display";
import type { RecordListPlace } from "@/lib/record-steps";
import { mayExport, useSession } from "@/lib/session";
import {
  type Attribute,
  attributeList,
  type DataObject,
  type Project,
  processList,
  type RecordRow,
  records,
} from "@/lib/tables";
import { unsentList } from "@/lib/unsent";
import { useWrite } from "@/lib/writes";
import { RecordDisplayMenu, type RecordDisplayProps } from "./record-display-menu";
import { RecordForm } from "./record-form";
import { RecordListMenu, recordExportInput } from "./record-list-menu";
import { RecordSelection } from "./record-selection";
import { linksOf, RecordTable, type ShownCase } from "./record-table";
import { type RecordListState, RecordViewsBar } from "./record-views";

const NEW = "new-record";
const IMPORT = "import-records";
export const RECORD_HEADING = "record-heading";
/** The list's name, read by a screen reader and focused on arrival; the header shows it. */
const OBJECT_HEADING = "object-heading";

/**
 * An Object's Records (docs/client/objects-and-records.md, Objects and records) in the frame the case list
 * has, as Linear keeps one frame for every list (wave 7, SC-7): the header with where the list sits
 * and its count, and New record, Import, and the page's own `frame.actions` at its end; then the
 * Views, the search, the filter, and the reader's own display in one bar, then the records as a
 * table that fills the width.
 */
export function RecordList({
  project,
  object,
  mayCreate,
  mayEdit = false,
  frame,
}: {
  project: Project;
  object: DataObject;
  mayCreate: boolean;
  /** Whether the reader may change the records' values, which the selection's Edit sets. */
  mayEdit?: boolean;
  /** Where the list sits, and the page's own actions before New record and Import. */
  frame: { crumbs: Crumb[]; actions?: ReactNode };
}) {
  const navigate = useNavigate();
  const { shown, setShown, q, clear } = useShownList(project.id, object.id);
  const shape = useRecordDisplay(project, object, shown.viewId);
  const { display } = shape.own;
  const read = useRecordRows(project.id, object, shown, q, display);
  const [creating, setCreating] = useState(false);
  // New record's kept values, read with the list so the form opens with them (review S4).
  useQuery({ ...unsentList({ object_id: object.id }), enabled: mayCreate });
  const params = { projectSlug: project.slug, objectSlug: object.slug };
  const importFile = () =>
    navigate({ to: "/projects/$projectSlug/objects/$objectSlug/import", params });
  // The list a record opened from it keeps, to step through: "2 of 34 in Parties" (OR-8).
  const viewName = useQuery(recordViews(project.id, object.id)).data?.items.find(
    (v) => v.id === shown.viewId,
  )?.name;
  const place: RecordListPlace = { input: read.input, name: viewName ?? object.plural_name };
  const open = async (recordId: string) => {
    await navigate({
      to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
      params: { ...params, recordId },
      state: { recordList: { ...place, index: read.rows.findIndex((r) => r.id === recordId) } },
    });
    focusShown(document.getElementById(RECORD_HEADING));
  };
  const { itemProps, focusFirstLoaded, selection } = useListNavigation(
    read.rows.map((r) => r.id),
    (id) => void open(id),
    read.query.isFetchingNextPage,
    { primary: true, selectable: true },
  );
  const router = useRouter();
  const hrefOf = (row: RecordRow) =>
    router.buildLocation({
      to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
      params: { ...params, recordId: row.id },
    }).href;
  const exportPicked = usePickedExport(project.id, object, read.input, shape, viewName);
  // useActions keeps whatever it is given each render, so the list needs no memo (web.md).
  useActions(
    mayCreate
      ? inGroup(object.plural_name, [
          { id: NEW, label: "New record", kind: "focus", run: () => setCreating(true) },
          {
            id: IMPORT,
            label: `Import ${object.plural_name.toLowerCase()}`,
            keywords: ["csv", "spreadsheet", "upload"],
            kind: "navigate",
            run: importFile,
          },
        ])
      : [],
  );
  const names = { one: object.name, many: object.plural_name };
  const setSearch = (next: string | undefined, replace: boolean) =>
    navigate({
      to: ".",
      search: (s: ObjectSearch) => {
        const { q: _was, ...rest } = s;
        return next ? { ...rest, q: next } : rest;
      },
      replace,
    });
  const { data, error } = read.query;
  const held = useHeld(data);
  const total = data?.pages[0]?.total;
  let list: ReactNode;
  if (!held) list = <Pending error={error} what="records" lines={6} />;
  else if (!read.rows.length)
    list = (
      <EmptyRecords
        names={names}
        filtered={!!shown.filter || !!q}
        onClear={clear}
        onNew={mayCreate ? () => setCreating(true) : undefined}
        importLink={mayCreate ? params : undefined}
      />
    );
  else
    list = (
      // Scrolls both ways from 768 px, under the bar, so the header stays in view (Attio).
      <div className="-mx-4 md:-mx-8 md:min-h-0 md:flex-1 md:overflow-auto md:border-t">
        <RecordTable
          names={names}
          projectSlug={project.slug}
          objectSlug={object.slug}
          rows={read.rows}
          columns={shownColumns(display, shape.attributes)}
          naming={shape.naming}
          display={display}
          onDisplay={(change) => shape.own.change(change)}
          cases={read.cases}
          links={read.links}
          total={held.pages[0]?.total ?? null}
          itemProps={itemProps}
          onOpen={(id) => void open(id)}
          place={place}
          selection={selection}
        />
        <RecordSelection
          rows={read.rows}
          selection={selection}
          hrefOf={hrefOf}
          names={names}
          attributes={shape.attributes}
          mayEdit={mayEdit}
          onExport={exportPicked}
        />
        <div className="px-4 md:px-8">
          <ShowMore pages={read.query} onMore={focusFirstLoaded} />
        </div>
      </div>
    );
  return (
    <>
      <RecordsHeader
        object={object}
        params={params}
        frame={frame}
        total={total}
        onNew={mayCreate ? () => setCreating(true) : undefined}
      />
      <h1 id={OBJECT_HEADING} tabIndex={-1} className="sr-only">
        {object.plural_name}
      </h1>
      <div className="flex flex-col gap-4 px-4 pt-4 text-sm md:min-h-0 md:flex-1 md:overflow-hidden md:px-8">
        <RecordViewsBar
          projectId={project.id}
          objectId={object.id}
          state={shown}
          onChange={setShown}
          definition={recordDefinition(display)}
          titleAttributeId={object.title_attribute_id}
          search={{
            value: q,
            onChange: setSearch,
            label: `Search ${object.plural_name.toLowerCase()}`,
          }}
          actions={
            <>
              <RecordDisplayMenu {...shape.menu} />
              <RecordListMenu
                projectId={object.project_id}
                names={names}
                input={read.input}
                columns={shownColumns(display, shape.attributes).map(columnKey)}
                listName={viewName ?? object.plural_name}
              />
            </>
          }
        />
        {/*
         * New record opens over the list, which never moves (wave 7, CT-3): a dialog near the top
         * from 768 px, a sheet from the bottom on a phone; Escape or Cancel closes it with focus back
         * on New, and what was typed is kept for the next.
         */}
        <FormDialog
          open={mayCreate && creating}
          onOpenChange={setCreating}
          title={`New ${object.name.toLowerCase()}`}
          size="md"
          finalFocus={() => document.getElementById(NEW)}
        >
          <RecordForm
            object={object}
            projectSlug={project.slug}
            onDone={(created) => {
              if (created) return void open(created);
              setCreating(false);
            }}
          />
        </FormDialog>
        {list}
      </div>
    </>
  );
}

/**
 * Exports the records picked as CSV, the list's columns and order (RL-1's selection export), where
 * the reader may export; none otherwise, so the bar offers no Export CSV.
 */
function usePickedExport(
  projectId: string,
  object: DataObject,
  input: Input<"list-records">,
  shape: { own: { display: RecordDisplay }; attributes: Attribute[] },
  viewName: string | undefined,
) {
  const write = useWrite("export-records", { invalidates: [] });
  const queryClient = useQueryClient();
  const names = { one: object.name, many: object.plural_name };
  if (!mayExport(useSession(), object.project_id ?? projectId)) return undefined;
  return (recordIds: readonly string[]) =>
    write
      .mutateAsync({
        ...recordExportInput(
          input,
          shownColumns(shape.own.display, shape.attributes).map(columnKey),
          viewName ?? object.plural_name,
        ),
        record_ids: [...recordIds],
      })
      .then(deliverExport(queryClient, names));
}

/**
 * How the list is shown: the Object's Attributes, the one that names each record, the View shown,
 * the reader's own display over its default, and the Display menu's props, Set default for
 * everyone among them where the reader may change the View.
 */
function useRecordDisplay(project: Project, object: DataObject, viewId: string | null) {
  const attributes = useSuspenseQuery(attributeList({ object_id: object.id })).data.items.filter(
    (a) => !a.archived_at,
  );
  const naming = namingAttribute(object, attributes);
  const row = useQuery(recordViews(project.id, object.id)).data?.items.find((v) => v.id === viewId);
  const own = useKeyedDisplay(
    project.id,
    recordListKey(object.id, viewId),
    recordViewDisplay(row, object, attributes),
  );
  // The View's filter with the reader's order and columns, and nothing a records list has no
  // place for, even from a View saved before records had a display of their own (N7).
  const setDefault = useSetDefault(project.id, project.name, row, own.reset);
  const menu: RecordDisplayProps = {
    display: own.display,
    onChange: (change: Partial<RecordDisplay>) => own.change(change),
    attributes,
    naming,
    differs: own.differs,
    onReset: own.reset,
    onSetDefault:
      setDefault.setDefault && row
        ? (then) =>
            setDefault.setDefault?.(
              {
                ...(row.definition.filter ? { filter: row.definition.filter } : {}),
                ...recordDefinition(own.display),
              },
              then,
            )
        : undefined,
    setDefaultState: setDefault,
    defaultFor: setDefault.defaultFor,
  };
  return { attributes, naming, own, menu };
}

/**
 * The records the list reads, 50 at a time in the display's order, with the case shown beside
 * each when the Object's records are the subject of a Process's cases.
 */
function useRecordRows(
  projectId: string,
  object: DataObject,
  shown: RecordListState,
  q: string | undefined,
  display: RecordDisplay,
) {
  const aboutCases =
    useQuery(processList(projectId)).data?.items.some((p) => p.object_id === object.id) ?? false;
  const input: Input<"list-records"> = {
    object_id: object.id,
    limit: 50,
    ...(shown.filter ? { filter: shown.filter } : {}),
    ...(q ? { q } : {}),
    sort: display.sort,
    ...(display.sort === "attribute" ? { sort_attribute: display.sort_attribute } : {}),
    direction: display.direction,
    ...(aboutCases ? { cases: true } : {}),
  };
  const query = useInfiniteQuery(records.infiniteListOptions(input));
  const pages = query.data?.pages ?? [];
  // The rows keep the order they were shown in while the list is read again, as the case list's
  // do (RL-3): a bulk edit or a change in place moves no row under the pointer though the list runs
  // last changed first, until the reader changes the list or opens it afresh (review S5).
  const entry = useLocation({ select: (location) => location.state.__TSR_key });
  const rows = useSteadyOrder(
    pages.flatMap((page) => page.items),
    JSON.stringify(input),
    { memory: `records@${entry}` },
  );
  const cases = aboutCases
    ? new Map<string, ShownCase>(
        pages.flatMap((page) => (page.cases ?? []).map((c) => [c.record_id, c] as const)),
      )
    : undefined;
  return {
    query,
    input,
    rows,
    cases,
    links: linksOf(pages.flatMap((page) => page.links ?? [])),
  };
}

/**
 * What an empty list says, in the app's one empty state (`NotHere`; final review I14): nothing
 * matches, or nothing yet, with New record and Import for who may, since a registry of hundreds is
 * imported, not typed (OR-7).
 */
function EmptyRecords({
  names,
  filtered,
  onClear,
  onNew,
  importLink,
}: {
  names: { one: string; many: string };
  filtered: boolean;
  /** Back to the View as saved, its search and filter cleared. */
  onClear: () => void;
  onNew: (() => void) | undefined;
  importLink: { projectSlug: string; objectSlug: string } | undefined;
}) {
  if (filtered)
    return (
      <NotHere
        level={2}
        title={`No ${names.many.toLowerCase()} match`}
        action={
          <Button variant="outline" touch onClick={onClear}>
            Clear filters
          </Button>
        }
      />
    );
  return (
    <NotHere
      level={2}
      title={`No ${names.many.toLowerCase()} yet`}
      action={
        (onNew || importLink) && (
          <div className="flex flex-wrap justify-center gap-2">
            {onNew && (
              <Button size="sm" touch onClick={onNew}>
                <PlusIcon aria-hidden />
                New {names.one.toLowerCase()}
              </Button>
            )}
            {importLink && (
              <Link
                to="/projects/$projectSlug/objects/$objectSlug/import"
                params={importLink}
                className={buttonVariants({ variant: "outline", size: "sm", touch: true })}
              >
                <UploadIcon aria-hidden />
                Import from a spreadsheet
              </Link>
            )}
          </div>
        )
      }
    />
  );
}

/**
 * The list the address shows (records-lists E-8): its View, the filter, the View's own unless the
 * address says otherwise, and the search; a change is a new address, so Back undoes it, as the
 * case list's filters do (docs/client-architecture.md).
 */
function useShownList(projectId: string, objectId: string) {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as ObjectSearch;
  const views = useQuery(recordViews(projectId, objectId)).data?.items;
  const ownOf = (viewId: string | null) => views?.find((v) => v.id === viewId)?.definition.filter;
  const viewId = search.view ?? null;
  const shown: RecordListState = { viewId, filter: shownFilter(search.filter, ownOf(viewId)) };
  const setShown = (next: RecordListState) =>
    void navigate({
      to: ".",
      search: (s: ObjectSearch) => addressOf(s, next, ownOf(next.viewId)),
    });
  // Back to the View as it is saved: no search, and its own filter, as the case list's Clear does.
  const clear = () => void navigate({ to: ".", search: viewId ? { view: viewId } : {} });
  return { shown, setShown, q: search.q, clear };
}

/**
 * The records' header: where the list sits and how many it holds, then the page's own actions, and
 * Import and New record for whoever may add one (`onNew`).
 */
function RecordsHeader({
  object,
  params,
  frame,
  total,
  onNew,
}: {
  object: DataObject;
  params: { projectSlug: string; objectSlug: string };
  frame: { crumbs: Crumb[]; actions?: ReactNode };
  total: number | null | undefined;
  onNew: (() => void) | undefined;
}) {
  return (
    <PageHeader
      crumbs={frame.crumbs}
      actions={
        <>
          {frame.actions}
          {onNew && (
            <Link
              id={IMPORT}
              to="/projects/$projectSlug/objects/$objectSlug/import"
              params={params}
              aria-label={`Import ${object.plural_name.toLowerCase()}`}
              className={buttonVariants({ variant: "ghost", size: "sm", touch: true })}
            >
              <UploadIcon aria-hidden />
              <span className="max-md:sr-only">Import</span>
            </Link>
          )}
          {onNew && (
            <Button id={NEW} variant="outline" size="sm" touch onClick={onNew}>
              <PlusIcon aria-hidden />
              {/* On a phone the button is its icon, so the header keeps one line. */}
              <span className="max-md:sr-only">New {object.name.toLowerCase()}</span>
            </Button>
          )}
        </>
      }
    >
      {total != null && (
        <span className="text-sm text-muted-foreground tabular-nums">
          {grouped(total)}
          <span className="sr-only">
            {" "}
            {noun(total, object.name, object.plural_name).toLowerCase()}
          </span>
        </span>
      )}
    </PageHeader>
  );
}
