import { useSuspenseQuery } from "@tanstack/react-query";
import { rowStandard } from "@/components/list-rows";
import { sortedByName } from "@/lib/order";
import { mayRun, useSession } from "@/lib/session";
import {
  type DefinitionSummary,
  objectList,
  type ProcessListItem,
  type Project,
  processList,
} from "@/lib/tables";
import { DefinitionSection, SummaryLine, useSummaries } from "./definition-section";
import { archivedByName } from "./definitions";
import { NEW_PROCESS_NAME, NewProcess } from "./new-process";

/** A process's row: its name, its current version, who published it, and its open cases. */
const row = (p: ProcessListItem, summary: DefinitionSummary | undefined) => ({
  key: p.slug,
  name: p.name,
  children: (
    <>
      <span data-row-title className={`min-w-0 break-words ${rowStandard.title}`}>
        {p.name}
      </span>
      <span className="text-muted-foreground">
        {p.current_version_number === null
          ? "No version yet"
          : `Version ${p.current_version_number}`}
      </span>
      <SummaryLine summary={summary} />
      <span className="text-muted-foreground">
        Open cases <span className="text-foreground">{p.open_cases}</span>
      </span>
    </>
  ),
});

/**
 * The project's processes, by name, each a link to its page with its current version, who changed
 * it, and its open cases; New process in the heading row for a reader who may create one, always,
 * which opens the chooser (AU-12): from scratch, a template, or a copy.
 */
export function Processes({ project }: { project: Project }) {
  const session = useSession();
  const all = useSuspenseQuery(processList(project.id)).data.items;
  const processes = sortedByName(all);
  const objects = useSuspenseQuery(objectList(project.id)).data.items.filter(
    (o) => !o.is_builtin && !o.archived_at,
  );
  const summaries = useSummaries(project.id);
  const mayCreate = mayRun(session, "create-process", project.id);
  const of = (p: ProcessListItem) => row(p, summaries.get(p.id));
  return (
    <DefinitionSection
      title="Processes"
      create={
        mayCreate && {
          label: "New process",
          form: () => <NewProcess project={project} objects={objects} processes={processes} />,
          focus: NEW_PROCESS_NAME,
        }
      }
      empty={
        mayCreate
          ? "No processes yet. New process starts one from scratch or from a template."
          : "No processes"
      }
      page={{
        link: (processSlug) => ({
          to: "/projects/$projectSlug/processes/$processSlug",
          params: { projectSlug: project.slug, processSlug },
        }),
        heading: "process-heading",
      }}
      rows={processes.filter((p) => !p.archived_at).map(of)}
      archived={archivedByName(processes).map(of)}
    />
  );
}
