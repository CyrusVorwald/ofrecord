import { useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId } from "react";
import { focusShown } from "@/lib/focus";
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

/**
 * The forms the project's processes may take in, its own and the organization's, by name, each a
 * link to its page; New form in the heading row for a reader who may create one in the project,
 * which opens the new form's editor, where its first version is made.
 */
export function Forms({ project }: { project: Project }) {
  const session = useSession();
  return (
    <DefinitionSection
      title="Forms"
      create={
        mayRun(session, "create-form", project.id) && {
          label: "New form",
          form: (close) => <CreateForm project={project} onClose={close} />,
        }
      }
      empty="No forms"
      page={{
        link: (formSlug) => ({
          to: "/projects/$projectSlug/forms/$formSlug",
          params: { projectSlug: project.slug, formSlug },
        }),
        heading: "form-heading",
      }}
      rows={byName(useSuspenseQuery(formList(project.id)).data.items).map((f) => ({
        key: f.slug,
        children: scoped(f),
      }))}
    />
  );
}

/** New form: its name and its slug; created with no version, its editor opens. */
function CreateForm({ project, onClose }: { project: Project; onClose: () => void }) {
  const navigate = useNavigate();
  const create = useWrite("create-form", { invalidates: [keys.lists("forms")] });
  return (
    <NewDefinition
      label="New form"
      act="Create form"
      write={create}
      prefix="form"
      onClose={onClose}
      onSubmit={(data) =>
        create.mutate(
          {
            project_id: project.id,
            name: String(data.get("name")),
            slug: String(data.get("slug")),
          },
          {
            onSuccess: async ({ form }) => {
              await navigate({
                to: "/projects/$projectSlug/forms/$formSlug/edit",
                params: { projectSlug: project.slug, formSlug: form.slug },
              });
              focusShown(document.getElementById("editor-heading"));
            },
          },
        )
      }
    />
  );
}

/** The policies the project's requirements may cite, its own and the organization's. */
export const Policies = ({ project }: { project: Project }) => (
  <DefinitionSection
    title="Policies"
    empty="No policies"
    rows={byName(useSuspenseQuery(policyList(project.id)).data.items).map((r) => ({
      key: r.id,
      children: scoped(r),
    }))}
  />
);
