import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { focusShown } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import { objectList, type Project, processList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { DefinitionSection, NewDefinition } from "./definition-section";
import { problemAt, Select } from "./fields";

/**
 * The project's processes, by name, each a link to its page with its current version and open
 * cases; New process in the heading row for a reader who may create one, once an object exists.
 */
export function Processes({ project }: { project: Project }) {
  const session = useSession();
  const processes = [...useSuspenseQuery(processList(project.id)).data.items].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const objects = useSuspenseQuery(objectList(project.id)).data.items.filter(
    (o) => !o.is_builtin && !o.archived_at,
  );
  const mayCreate = mayRun(session, "create-process", project.id);
  return (
    <DefinitionSection
      title="Processes"
      create={
        mayCreate &&
        objects.length > 0 && {
          label: "New process",
          form: (close) => <CreateProcess project={project} objects={objects} onClose={close} />,
        }
      }
      empty={mayCreate && !objects.length ? "Enable a template first." : "No processes"}
      page={{
        link: (processSlug) => ({
          to: "/projects/$projectSlug/processes/$processSlug",
          params: { projectSlug: project.slug, processSlug },
        }),
        heading: "process-heading",
      }}
      rows={processes.map((p) => ({
        key: p.slug,
        children: (
          <>
            <span className="min-w-0 font-medium break-words">{p.name}</span>
            <span className="text-muted-foreground">
              {p.current_version_number === null
                ? "No version yet"
                : `Version ${p.current_version_number}`}
            </span>
            <span className="text-muted-foreground md:ml-auto">
              Open cases <span className="text-foreground">{p.open_cases}</span>
            </span>
          </>
        ),
      }))}
    />
  );
}

/**
 * New process: its name, its slug, and the object its cases are about. Once created, its editor
 * opens, where its first version is made.
 */
function CreateProcess({
  project,
  objects,
  onClose,
}: {
  project: Project;
  objects: { id: string; name: string }[];
  onClose: () => void;
}) {
  const id = useId();
  const navigate = useNavigate();
  const [objectId, setObjectId] = useState(objects[0]?.id ?? "");
  const create = useWrite("create-process", {
    invalidates: [keys.lists("processes", { project_id: project.id })],
  });
  return (
    <NewDefinition
      id={id}
      label="New process"
      prefix="process"
      act="Create process"
      write={create}
      paths={["object_id"]}
      after={
        <Select
          id={`${id}-object_id`}
          label="Object"
          value={objectId}
          onChange={setObjectId}
          problem={problemAt(create.error, "object_id")}
          className="md:w-auto"
        >
          {objects.map((o) => (
            <NativeSelectOption key={o.id} value={o.id}>
              {o.name}
            </NativeSelectOption>
          ))}
        </Select>
      }
      onClose={onClose}
      onSubmit={(data) =>
        create.mutate(
          {
            project_id: project.id,
            object_id: objectId,
            name: String(data.get("name")),
            slug: String(data.get("slug")),
          },
          {
            onSuccess: async (process) => {
              await navigate({
                to: "/projects/$projectSlug/processes/$processSlug/edit",
                params: { projectSlug: project.slug, processSlug: process.slug },
              });
              focusShown(document.getElementById("editor-heading"));
            },
          },
        )
      }
    />
  );
}
