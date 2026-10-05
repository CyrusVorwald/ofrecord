import { Button } from "@ofrecord/ui/components/button";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { Facts } from "@/components/facts";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { ShowMore } from "@/components/show-more";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { focusShown, useFocusOn } from "@/lib/focus";
import { type DataObject, type Project, recordName, records } from "@/lib/tables";
import { RecordForm } from "./record-form";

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
  const query = useInfiniteQuery(records.infiniteListOptions({ object_id: object.id, limit: 50 }));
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
  );
  usePaletteGroups(
    useMemo(
      () =>
        mayCreate
          ? [
              {
                value: object.plural_name,
                items: [{ value: NEW, label: "New record", run: () => setCreating(true) }],
              },
            ]
          : [],
      [mayCreate, object.plural_name],
    ),
  );
  let list: ReactNode;
  if (!data)
    list = error ? (
      <ErrorMessage error={error} />
    ) : (
      <p aria-busy className="text-muted-foreground">
        Loading the records
      </p>
    );
  else if (!rows.length) list = <p className="text-muted-foreground">No records</p>;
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
                className="flex flex-col gap-1 px-4 py-2.5 outline-none hover:bg-muted/50 focus-visible:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset md:flex-row md:items-baseline md:gap-4"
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
          <Button
            id={NEW}
            variant="outline"
            size="sm"
            touch
            className="self-start"
            onClick={() => setCreating(true)}
          >
            <PlusIcon aria-hidden />
            New record
          </Button>
        ))}
      {list}
      <ShowMore pages={query} onMore={focusFirstLoaded} />
    </div>
  );
}
