import { cn } from "@ofrecord/ui/lib/utils";
import { useInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { AskButton, useAssistantOpen, WithAssistant } from "@/components/assistant/assistant-panel";
import { Comments } from "@/components/case/comments";
import { useMayChange, useObjectCrumbs } from "@/components/objects/object-page";
import { Section } from "@/components/section";
import { PageHeader } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { PartyViews } from "@/components/views/pinned-views";
import { inGroup, useActions } from "@/lib/actions";
import { focusShown } from "@/lib/focus";
import { formatInstant } from "@/lib/format";
import {
  type DataObject,
  type Project,
  recordCases,
  recordName,
  recordOptions,
} from "@/lib/tables";
import { RecordCases } from "./record-cases";
import { RecordDetails, valueId } from "./record-details";
import { useRecordFields } from "./record-form";
import { RECORD_HEADING } from "./record-list";
import { RecordPeople } from "./record-people";
import { linksOf } from "./record-table";
import { ValueHistory } from "./value-history";

const EDIT = "edit-record";

export function RecordPage({
  project,
  object,
  recordId,
  asOf,
  invite = false,
}: {
  project: Project;
  object: DataObject;
  recordId: string;
  asOf: string | undefined;
  /** Whether a Party's invite form opens with the page (`?invite`). */
  invite?: boolean;
}) {
  // Found by the loader, which answers not found for a record the reader cannot see.
  const { items, links } = useSuspenseQuery(recordOptions(recordId, asOf)).data;
  const record = items[0] as (typeof items)[number];
  const fields = useRecordFields(object.id);
  const editable = useMayChange(project, object, "update-record") && !asOf;
  // A Party's cases are the assistant's scope here; no other record offers it.
  const assistant = useAssistantOpen(!!record.people && !asOf);
  const { name } = recordName(record, object.name);
  // Whether a change re-checks open cases, from the first page of the record's cases.
  const rechecks =
    useInfiniteQuery(recordCases.infiniteListOptions({ record_id: record.id, limit: 50 })).data
      ?.pages[0]?.rechecks ?? null;
  useActions(
    useMemo(
      () =>
        editable && fields[0]
          ? inGroup("Record", [
              {
                id: EDIT,
                label: "Edit record",
                kind: "focus",
                run: () =>
                  focusShown(document.getElementById(valueId(record.id, fields[0]?.slug ?? ""))),
              },
            ])
          : [],
      [editable, fields, record.id],
    ),
  );
  return (
    <>
      <PageHeader
        crumbs={[...useObjectCrumbs(project, object), { label: name }]}
        actions={
          // A Party's cases, across the Projects the reader sees, are the assistant's scope here.
          record.people &&
          !asOf && (
            <AskButton open={assistant.open} onClick={() => assistant.setOpen(!assistant.open)} />
          )
        }
      />
      <WithAssistant
        scope={{ kind: "party", record_id: record.id }}
        title={`${name}'s cases`}
        open={assistant.open && assistant.available && !!record.people && !asOf}
        onOpenChange={assistant.setOpen}
      >
        {/*
         * From 1280 px the main column takes the width left and the side column is held at the
         * right edge, 384 px, as GitHub's and Attio's are; narrower, the side column follows.
         */}
        <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto xl:flex-row xl:overflow-hidden">
          <div className="min-w-0 xl:flex-1 xl:overflow-y-auto">
            <div className="@container flex max-w-3xl flex-col gap-6 px-4 py-6 md:px-8">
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
              <Section title="Details">
                <RecordDetails
                  record={record}
                  name={name}
                  fields={fields}
                  editable={editable}
                  rechecks={rechecks}
                  links={linksOf(links ?? []).get(record.id) ?? new Map()}
                  projectSlug={project.slug}
                  asOf={asOf}
                />
              </Section>
              {/* The Views pinned on a Party's page, in each Project (wave 6). */}
              {record.people && !asOf && <PartyViews recordId={record.id} />}
              {/* The server lists people for a Party's record alone, and for none read as of an instant. */}
              {record.people && (
                <RecordPeople recordId={record.id} people={record.people} inviting={invite} />
              )}
              <Section title="History">
                <ValueHistory
                  recordId={record.id}
                  createdAt={record.created_at}
                  asOf={asOf}
                  projectSlug={project.slug}
                />
              </Section>
            </div>
          </div>
          <div className="flex flex-col gap-6 border-t px-4 py-6 md:px-8 xl:w-96 xl:shrink-0 xl:overflow-y-auto xl:border-t-0 xl:border-l xl:px-6">
            <RecordCases recordId={record.id} name={name} />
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
      </WithAssistant>
    </>
  );
}
