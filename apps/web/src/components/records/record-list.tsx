import { cn } from "@ofrecord/ui/lib/utils";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { AddButton } from "@/components/card-stack";
import { Pending } from "@/components/error-message";
import { Facts } from "@/components/facts";
import { rowLink } from "@/components/list-rows";
import { ShowMore } from "@/components/show-more";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { inGroup, useActions } from "@/lib/actions";
import { focusShown, useFocusOn } from "@/lib/focus";
import { type DataObject, type Project, recordName, records } from "@/lib/tables";
import { RecordForm } from "./record-form";
import { type RecordListState, RecordViewsBar, recordViews } from "./record-views";

const NEW = "new-record";
export const RECORD_HEADING = "record-heading";

export function RecordList({
  project,
  object,
  mayCreate,
}: {
  project: Project;
  object: DataObject;
  mayCreate: boolean;
}) {
  const navigate = useNavigate();
  const [shown, setShown] = useState<RecordListState>({ viewId: null, filter: undefined });
  useOpenedView(project.id, object.id, shown, setShown);
  const query = useInfiniteQuery(
    records.infiniteListOptions({
      object_id: object.id,
      limit: 50,
      ...(shown.filter ? { filter: shown.filter } : {}),
    }),
  );
  const { data, error } = query;
  const [creating, setCreating] = useState(false);
  const focusOn = useFocusOn();
  const rows = data?.pages.flatMap((page) => page.items) ?? [];
  const params = { projectSlug: project.slug, objectSlug: object.slug };
  const open = async (recordId: string) => {
    await navigate({
      to: "/projects/$projectSlug/objects/$objectSlug/records/$recordId",
      params: { ...params, recordId },
    });
    focusShown(document.getElementById(RECORD_HEADING));
  };
  const { itemProps, focusFirstLoaded } = useListNavigation(
    rows.map((r) => r.id),
    (id) => void open(id),
    query.isFetchingNextPage,
    { primary: true },
  );
  useActions(
    useMemo(
      () =>
        mayCreate
          ? inGroup(object.plural_name, [
              { id: NEW, label: "New record", kind: "focus", run: () => setCreating(true) },
            ])
          : [],
      [mayCreate, object.plural_name],
    ),
  );
  let list: ReactNode;
  if (!data) list = <Pending error={error} what="records" />;
  else if (!rows.length)
    list = (
      <p className="text-muted-foreground">
        {shown.filter ? "No records match these filters" : "No records"}
      </p>
    );
  else
    list = (
      <ul aria-label={object.plural_name} className="-mx-4 flex flex-col divide-y">
        {rows.map((record) => {
          const { name, rest } = recordName(record, object.name);
          return (
            <li key={record.id}>
              <Link
                to="/projects/$projectSlug/objects/$objectSlug/records/$recordId"
                params={{ ...params, recordId: record.id }}
                {...itemProps(record.id)}
                className={cn(
                  rowLink,
                  "flex flex-col gap-1 md:flex-row md:items-baseline md:gap-4",
                )}
              >
                <span className="min-w-0 font-medium break-words md:w-56 md:shrink-0 md:truncate">
                  {name}
                </span>
                <span className="min-w-0 text-muted-foreground">
                  <Facts facts={rest.slice(0, 3).map((f) => [f.label, f.text])} inline />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    );
  return (
    <div className="flex flex-col gap-4">
      {mayCreate &&
        (creating ? (
          <RecordForm
            objectId={object.id}
            onDone={(created) => {
              if (created) return void open(created);
              setCreating(false);
              focusOn(NEW);
            }}
          />
        ) : (
          <AddButton id={NEW} onClick={() => setCreating(true)}>
            New record
          </AddButton>
        ))}
      <RecordViewsBar
        projectId={project.id}
        objectId={object.id}
        state={shown}
        onChange={setShown}
      />
      {list}
      <ShowMore pages={query} onMore={focusFirstLoaded} />
    </div>
  );
}

/** The View an address names (a favourite's link), opened once its row is read. */
function useOpenedView(
  projectId: string,
  objectId: string,
  shown: RecordListState,
  setShown: (state: RecordListState) => void,
) {
  const wanted = useSearch({ strict: false, select: (s: { view?: string }) => s.view });
  const row = useQuery({ ...recordViews(projectId, objectId), enabled: !!wanted }).data?.items.find(
    (v) => v.id === wanted,
  );
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!row || opened.current === row.id) return;
    opened.current = row.id;
    if (shown.viewId !== row.id) setShown({ viewId: row.id, filter: row.definition.filter });
  }, [row, shown.viewId, setShown]);
}
