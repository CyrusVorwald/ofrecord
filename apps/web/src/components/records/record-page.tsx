import { Button } from "@ofrecord/ui/components/button";
import { Skeleton } from "@ofrecord/ui/components/skeleton";
import { cn } from "@ofrecord/ui/lib/utils";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Comments } from "@/components/case/history-list";
import { ErrorMessage } from "@/components/error-message";
import { Facts } from "@/components/facts";
import { useMayChange, useObjectCrumbs } from "@/components/objects/object-page";
import { Section } from "@/components/section";
import { usePaletteGroups } from "@/components/shell/command-palette";
import { PageHeader } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { useFocusOn } from "@/lib/focus";
import { formatInstant } from "@/lib/format";
import {
  cases,
  type DataObject,
  type Project,
  type RecordRow,
  recordName,
  recordOptions,
} from "@/lib/tables";
import { RecordForm, useRecordFields } from "./record-form";
import { RECORD_HEADING } from "./record-list";
import { ValueHistory } from "./value-history";

const EDIT = "edit-record";

export function RecordPage({
  project,
  object,
  recordId,
  asOf,
}: {
  project: Project;
  object: DataObject;
  recordId: string;
  asOf: string | undefined;
}) {
  // Found by the loader, which answers not found for a record the reader cannot see.
  const record = useSuspenseQuery(recordOptions(recordId, asOf)).data.items[0] as RecordRow;
  const fields = useRecordFields(object.id);
  const editable = useMayChange(project, object, "update-record") && !asOf;
  const [editing, setEditing] = useState(false);
  const { name } = recordName(record, object.name);
  const edit = () => setEditing(true);
  usePaletteGroups(
    useMemo(
      () =>
        editable && !editing
          ? [{ value: "Record", items: [{ value: EDIT, label: "Edit record", run: edit }] }]
          : [],
      [editable, editing],
    ),
  );
  const focusOn = useFocusOn();
  const done = () => {
    setEditing(false);
    focusOn(EDIT);
  };
  const byField = new Map(record.facts.map((f) => [f.slug, f.text]));
  return (
    <>
      <PageHeader crumbs={[...useObjectCrumbs(project, object), { label: name }]} />
      <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto xl:flex-row xl:overflow-hidden">
        <div className="flex max-w-3xl min-w-0 flex-col gap-6 px-4 py-6 md:px-8 xl:flex-1 xl:overflow-y-auto">
          <h1
            id={RECORD_HEADING}
            tabIndex={-1}
            className="text-xl font-semibold tracking-tight wrap-anywhere outline-none"
          >
            {name}
          </h1>
          {asOf && (
            <p
              role="status"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-muted px-3 py-2 text-sm"
            >
              <span>As of {formatInstant(asOf)}</span>
              <Link to="." search={{}} className={cn(textLink, "font-medium")}>
                Back to now
              </Link>
            </p>
          )}
          <Section
            title="Details"
            actions={
              editable &&
              (editing ? (
                // The button's height, so the heading keeps its place while the form is open.
                <span aria-hidden className="h-7 max-md:h-11" />
              ) : (
                <Button id={EDIT} variant="ghost" size="sm" touch onClick={edit}>
                  Edit
                </Button>
              ))
            }
          >
            {editing ? (
              <RecordForm objectId={object.id} record={record} onDone={done} />
            ) : (
              <Facts
                facts={fields.map((f) => [
                  f.label,
                  byField.get(f.slug) ?? <span className="text-muted-foreground">Not set</span>,
                ])}
              />
            )}
          </Section>
          <Section title="History">
            <ValueHistory recordId={record.id} asOf={asOf} />
          </Section>
        </div>
        <div className="flex flex-col gap-6 border-t px-4 py-6 md:px-8 xl:w-80 xl:overflow-y-auto xl:border-t-0 xl:border-l xl:px-6">
          <OpenCases project={project} recordId={record.id} />
          <Section title="Comments">
            <Comments
              place={{
                subject: { record_id: record.id },
                projectId: record.project_id ?? undefined,
              }}
              asOf={asOf}
              readOnly={!!asOf}
            />
          </Section>
        </div>
      </div>
    </>
  );
}

/** The cases of this project still open about the record, which a change evaluates again. */
function OpenCases({ project, recordId }: { project: Project; recordId: string }) {
  const { data, error } = useQuery(
    cases.listOptions({
      project_id: project.id,
      record_id: recordId,
      final_state: "active",
      limit: 50,
    }),
  );
  return (
    <Section title="Open cases">
      {!data ? (
        error ? (
          <ErrorMessage error={error} />
        ) : (
          <Skeleton aria-busy className="h-9 w-full" />
        )
      ) : data.items.length ? (
        <ul className="-mx-2 flex flex-col">
          {data.items.map((c) => (
            <li key={c.id}>
              <Link
                to="/projects/$projectSlug/cases/$caseId"
                params={{ projectSlug: project.slug, caseId: c.id }}
                className="flex flex-col rounded-md px-2 py-1.5 text-sm outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 max-md:min-h-11"
              >
                <span className="flex gap-2">
                  <span className="shrink-0 text-muted-foreground tabular-nums">
                    Case {c.number}
                  </span>
                  <span className="min-w-0 truncate font-medium">{c.title}</span>
                </span>
                <span className="text-xs text-muted-foreground">{c.process_name}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No open cases</p>
      )}
    </Section>
  );
}
