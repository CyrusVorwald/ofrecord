import { Button } from "@ofrecord/ui/components/button";
import { cn } from "@ofrecord/ui/lib/utils";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { AskButton, useAssistantOpen, WithAssistant } from "@/components/assistant/assistant-panel";
import { Comments } from "@/components/case/comments";
import { Facts } from "@/components/facts";
import { useMayChange, useObjectCrumbs } from "@/components/objects/object-page";
import { Section } from "@/components/section";
import { PageHeader } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { PartyViews } from "@/components/views/pinned-views";
import { inGroup, useActions } from "@/lib/actions";
import { useFocusOn } from "@/lib/focus";
import { formatInstant } from "@/lib/format";
import { type DataObject, type Project, recordName, recordOptions } from "@/lib/tables";
import { RecordCases } from "./record-cases";
import { RecordForm, useRecordFields } from "./record-form";
import { RECORD_HEADING } from "./record-list";
import { RecordPeople } from "./record-people";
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
  const { items } = useSuspenseQuery(recordOptions(recordId, asOf)).data;
  const record = items[0] as (typeof items)[number];
  const fields = useRecordFields(object.id);
  const editable = useMayChange(project, object, "update-record") && !asOf;
  const [editing, setEditing] = useState(false);
  // A Party's cases are the assistant's scope here; no other record offers it.
  const assistant = useAssistantOpen(!!record.people && !asOf);
  const { name } = recordName(record, object.name);
  const edit = () => setEditing(true);
  useActions(
    useMemo(
      () =>
        editable && !editing
          ? inGroup("Record", [{ id: EDIT, label: "Edit record", kind: "focus", run: edit }])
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
        projectSlug={project.slug}
        open={assistant.open && assistant.available && !!record.people && !asOf}
        onOpenChange={assistant.setOpen}
      >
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
            {/* The Views pinned on a Party's page, in each Project (wave 6). */}
            {record.people && !asOf && <PartyViews recordId={record.id} />}
            {/* The server lists people for a Party's record alone, and for none read as of an instant. */}
            {record.people && (
              <RecordPeople recordId={record.id} people={record.people} inviting={invite} />
            )}
            <Section title="History">
              <ValueHistory recordId={record.id} asOf={asOf} />
            </Section>
          </div>
          <div className="flex flex-col gap-6 border-t px-4 py-6 md:px-8 xl:w-80 xl:overflow-y-auto xl:border-t-0 xl:border-l xl:px-6">
            <RecordCases recordId={record.id} />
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
