import { cn } from "@ofrecord/ui/lib/utils";
import { useInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { AskButton, useAssistantOpen, WithAssistant } from "@/components/assistant/assistant-panel";
import { Comments } from "@/components/case/comments";
import { useMayChange } from "@/components/objects/object-page";
import { useObjectCrumbs } from "@/components/objects/object-route";
import { Section } from "@/components/section";
import { PageHeader } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { PartyViews } from "@/components/views/pinned-views";
import { useWide } from "@/hooks/use-wide";
import { bind, inGroup, useActions } from "@/lib/actions";
import type { Output } from "@/lib/api";
import { focusComposer, useMayComment } from "@/lib/comments";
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
import { RecordStepper } from "./record-stepper";
import { linksOf } from "./record-table";
import { ValueHistory } from "./value-history";

const EDIT = "edit-record";

/** `Section`'s own layout, kept where a class is added to it. */
const sectionClass = "flex scroll-mt-6 flex-col gap-2";

/** The record page's own keys (OBJ-X3): E edits its first value, M comments, as Linear's issue page. */
const RECORD_KEYS = { edit: bind("e"), comment: bind("m") };

/** The Organization's built-in Party, whose cases a case list filters by. */
const isParty = (object: DataObject) => object.is_builtin && object.slug === "party";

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
  useRecordKeys(
    record.id,
    editable ? fields[0]?.slug : undefined,
    useMayComment(record.project_id ?? undefined) && !asOf,
  );
  const wide = useWide();
  const cases = (
    <RecordCases
      recordId={record.id}
      name={name}
      party={isParty(object)}
      className={sectionClass}
    />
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
      >
        {!asOf && (
          <RecordStepper projectSlug={project.slug} objectSlug={object.slug} recordId={record.id} />
        )}
      </PageHeader>
      <WithAssistant
        scope={{ kind: "party", record_id: record.id }}
        title={`${name}'s cases`}
        open={assistant.open && assistant.available && !!record.people && !asOf}
        onOpenChange={assistant.setOpen}
      >
        {/*
         * From 1280 px the main column takes the width left and the side column is held at the
         * right edge, 384 px, as GitHub's and Attio's are. Narrower, the columns' sections are one
         * column, what the reader acts on first (OBJ-X4): Details, Cases, People, History, then
         * Comments, as GitHub puts its side column above the timeline; the Cases are drawn where
         * they stand at each width, so they are read and reached by Tab in the order they show
         * (WCAG 1.3.2; final review CMP-12's reading-order check found them read after History).
         */}
        <div className="flex flex-col md:min-h-0 md:flex-1 md:overflow-y-auto xl:overflow-hidden">
          <div className="@container flex max-w-3xl flex-col gap-6 px-4 py-6 md:px-8 xl:min-h-0 xl:max-w-none xl:flex-1 xl:flex-row xl:gap-0 xl:p-0">
            <div className="contents xl:block xl:min-w-0 xl:flex-1 xl:overflow-y-auto">
              <div className="contents xl:@container xl:flex xl:max-w-3xl xl:flex-col xl:gap-6 xl:px-8 xl:py-6">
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
                {!wide && cases}
                <PartyParts record={record} asOf={asOf} invite={invite} />
                <Section title="History" className={sectionClass}>
                  <ValueHistory
                    recordId={record.id}
                    createdAt={record.created_at}
                    asOf={asOf}
                    projectSlug={project.slug}
                  />
                </Section>
              </div>
            </div>
            <div className="contents xl:flex xl:w-96 xl:shrink-0 xl:flex-col xl:gap-6 xl:overflow-y-auto xl:border-l xl:px-6 xl:py-6">
              {wide && cases}
              <Section title="Comments" className={sectionClass}>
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
        </div>
      </WithAssistant>
    </>
  );
}

/**
 * The record page's own actions and keys (OBJ-X3): Edit record, E, puts focus on the first value
 * where the reader may change it; Comment, M, in the comment field where they may comment.
 */
function useRecordKeys(recordId: string, firstSlug: string | undefined, mayComment: boolean) {
  const edit = {
    id: EDIT,
    label: "Edit record",
    key: RECORD_KEYS.edit,
    kind: "focus" as const,
    run: () => focusShown(document.getElementById(valueId(recordId, firstSlug ?? ""))),
  };
  const comment = {
    id: "comment",
    label: "Comment",
    key: RECORD_KEYS.comment,
    keywords: ["comment", "note", "discuss"],
    kind: "focus" as const,
    run: focusComposer,
  };
  // useActions keeps whatever it is given each render, so the list needs no memo (web.md).
  useActions(inGroup("Record", [...(firstSlug ? [edit] : []), ...(mayComment ? [comment] : [])]));
}

/**
 * A Party's own parts, after its cases: the Views pinned on its page in each Project (wave 6), and
 * its people, which the server lists for a Party's record alone, and for none as of an instant.
 */
function PartyParts({
  record,
  asOf,
  invite,
}: {
  record: Output<"get-records-by-ids">["items"][number];
  asOf: string | undefined;
  invite: boolean;
}) {
  if (!record.people) return null;
  return (
    <>
      {!asOf && (
        <div className="flex flex-col gap-6">
          <PartyViews recordId={record.id} />
        </div>
      )}
      <div>
        <RecordPeople recordId={record.id} people={record.people} inviting={invite} />
      </div>
    </>
  );
}
