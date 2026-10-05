import { useSuspenseQuery } from "@tanstack/react-query";
import { useId } from "react";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import { formList, objectList, type Project, policyList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { DefinitionSection, NewDefinition } from "./definition-section";
import { problemAt, TextField } from "./fields";

/** A definition's name, its slug muted, and "Across the organization" for one of no project. */
const scoped = (d: { name: string; slug: string; project_id: string | null }) => (
  <>
    <span className="min-w-0 font-medium break-words">{d.name}</span>
    <span className="min-w-0 text-muted-foreground break-words">{d.slug}</span>
    {d.project_id === null && (
      <span className="text-muted-foreground md:ml-auto">Across the organization</span>
    )}
  </>
);

const byName = <T extends { name: string; archived_at: string | null }>(rows: T[]) =>
  rows.filter((r) => !r.archived_at).sort((a, b) => a.name.localeCompare(b.name));

/**
 * The objects the project's records are of, its own and the organization's, by name, each a link
 * to its attributes; New object in the heading row for a reader who may create one, which opens
 * the new object's attributes with focus on its name.
 */
export function Objects({ project }: { project: Project }) {
  const session = useSession();
  return (
    <DefinitionSection
      title="Objects"
      create={
        mayRun(session, "create-object", project.id) && {
          label: "New object",
          form: (close, open) => (
            <CreateObject project={project} onClose={close} onCreated={open} />
          ),
        }
      }
      empty="No objects"
      page={{
        link: (objectSlug) => ({
          to: "/projects/$projectSlug/objects/$objectSlug/attributes",
          params: { projectSlug: project.slug, objectSlug },
        }),
        heading: "object-heading",
      }}
      rows={byName(useSuspenseQuery(objectList(project.id)).data.items).map((o) => ({
        key: o.slug,
        children: scoped(o),
      }))}
    />
  );
}

/** New object: its name, its plural name, and its slug. */
function CreateObject({
  project,
  onClose,
  onCreated,
}: {
  project: Project;
  onClose: () => void;
  onCreated: (slug: string) => void;
}) {
  const id = useId();
  const create = useWrite("create-object", {
    invalidates: [keys.lists("objects", { project_id: project.id })],
  });
  return (
    <NewDefinition
      id={id}
      label="New object"
      act="Create object"
      write={create}
      prefix="object"
      paths={["plural_name"]}
      beside={
        <TextField
          id={`${id}-plural_name`}
          name="plural_name"
          label="Plural name"
          problem={problemAt(create.error, "plural_name")}
          aria-required
        />
      }
      onClose={onClose}
      onSubmit={(data) =>
        create.mutate(
          {
            project_id: project.id,
            name: String(data.get("name")),
            plural_name: String(data.get("plural_name")),
            slug: String(data.get("slug")),
          },
          { onSuccess: (object) => onCreated(object.slug) },
        )
      }
    />
  );
}

/** Definitions listed with no page of their own yet, by name, their rows plain. */
const unlinked = (
  title: string,
  rows: {
    id: string;
    name: string;
    slug: string;
    project_id: string | null;
    archived_at: string | null;
  }[],
) => (
  <DefinitionSection
    title={title}
    empty={`No ${title.toLowerCase()}`}
    rows={byName(rows).map((r) => ({ key: r.id, children: scoped(r) }))}
  />
);

/** The forms the project's processes may take in, its own and the organization's. */
export const Forms = ({ project }: { project: Project }) =>
  unlinked("Forms", useSuspenseQuery(formList(project.id)).data.items);

/** The policies the project's requirements may cite, its own and the organization's. */
export const Policies = ({ project }: { project: Project }) =>
  unlinked("Policies", useSuspenseQuery(policyList(project.id)).data.items);
