import { Button } from "@ofrecord/ui/components/button";
import { Field, FieldLabel } from "@ofrecord/ui/components/field";
import { Item } from "@ofrecord/ui/components/item";
import { NativeSelect, NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { ErrorMessage } from "@/components/error-message";
import { Section } from "@/components/section";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { focusShown } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import { objectList, type Project, processList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { atNameOrSlug, NameAndSlug } from "./fields";

/**
 * The project's processes, by name, each a link to its page with its current version and open
 * cases; New process in the heading row for a reader who may create one, once an object exists.
 */
export function Processes({ project }: { project: Project }) {
  const session = useSession();
  const navigate = useNavigate();
  const processes = [...useSuspenseQuery(processList(project.id)).data.items].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const objects = useSuspenseQuery(objectList(project.id)).data.items.filter(
    (o) => !o.is_builtin && !o.archived_at,
  );
  const mayCreate = mayRun(session, "create-process", project.id);
  const [creating, setCreating] = useState(false);
  const newProcess = useRef<HTMLButtonElement>(null);
  const closeCreate = () => {
    setCreating(false);
    newProcess.current?.focus();
  };
  const open = async (processSlug: string) => {
    await navigate({
      to: "/projects/$projectSlug/processes/$processSlug",
      params: { projectSlug: project.slug, processSlug },
    });
    focusShown(document.getElementById("process-heading"));
  };
  const { itemProps } = useListNavigation(
    processes.map((p) => p.slug),
    (slug) => void open(slug),
  );
  return (
    <Section
      title="Processes"
      actions={
        mayCreate &&
        objects.length > 0 && (
          <Button
            ref={newProcess}
            variant="ghost"
            size="sm"
            touch
            aria-expanded={creating}
            onClick={() => setCreating(true)}
          >
            <PlusIcon aria-hidden />
            New process
          </Button>
        )
      }
    >
      {mayCreate && !objects.length && (
        <p className="text-muted-foreground">Enable a template first.</p>
      )}
      {creating && (
        <CreateProcess
          project={project}
          objects={objects}
          onClose={closeCreate}
          onCreated={async (processSlug) => {
            await navigate({
              to: "/projects/$projectSlug/processes/$processSlug/edit",
              params: { projectSlug: project.slug, processSlug },
            });
            focusShown(document.getElementById("editor-heading"));
          }}
        />
      )}
      {!processes.length && <p className="text-muted-foreground">No processes</p>}
      <ul aria-label="Processes" className="-mx-3 flex flex-col">
        {processes.map((p) => (
          <li key={p.id}>
            <Item
              render={
                <Link
                  to="/projects/$projectSlug/processes/$processSlug"
                  params={{ projectSlug: project.slug, processSlug: p.slug }}
                />
              }
              {...itemProps(p.slug)}
              className="max-md:flex-col max-md:items-start max-md:gap-1"
            >
              <span className="min-w-0 font-medium break-words">{p.name}</span>
              <span className="text-muted-foreground">
                {p.current_version_number === null
                  ? "No version yet"
                  : `Version ${p.current_version_number}`}
              </span>
              <span className="text-muted-foreground md:ml-auto">
                Open cases <span className="text-foreground">{p.open_cases}</span>
              </span>
            </Item>
          </li>
        ))}
      </ul>
    </Section>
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
  onCreated,
}: {
  project: Project;
  objects: { id: string; name: string }[];
  onClose: () => void;
  onCreated: (slug: string) => Promise<void>;
}) {
  const id = useId();
  const create = useWrite("create-process", {
    invalidates: [keys.lists("processes", { project_id: project.id })],
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    create.mutate(
      {
        project_id: project.id,
        object_id: String(data.get("object_id")),
        name: String(data.get("name")),
        slug: String(data.get("slug")),
      },
      { onSuccess: (process) => onCreated(process.slug) },
    );
  };
  return (
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
      aria-label="New process"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-end">
        <NameAndSlug id={id} error={create.error} prefix="process" />
        <Field className="md:w-auto">
          <FieldLabel htmlFor={`${id}-object`}>Object</FieldLabel>
          <NativeSelect
            id={`${id}-object`}
            name="object_id"
            defaultValue={objects[0]?.id}
            data-touch
          >
            {objects.map((o) => (
              <NativeSelectOption key={o.id} value={o.id}>
                {o.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <div className="flex gap-2">
          <CommandButton type="submit" touch pending={create.isPending}>
            Create process
          </CommandButton>
          <Button variant="ghost" touch onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
      {create.error && !atNameOrSlug(create.error) && <ErrorMessage error={create.error} />}
    </form>
  );
}
