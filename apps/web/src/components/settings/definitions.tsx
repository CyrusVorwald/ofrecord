import { useSuspenseQuery } from "@tanstack/react-query";
import { type LinkOptions, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { problemAt, TextField } from "@/components/fields";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import { bySlugProjectFirst, formList, objectList, type Project, policyList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { DefinitionSection, NewDefinition } from "./definition-section";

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

const sortedByName = <T extends { name: string }>(rows: T[]) =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name));
const byName = <T extends { name: string; archived_at: string | null }>(rows: T[]) =>
  sortedByName(rows.filter((r) => !r.archived_at));
/** The archived, by name, which a section lists behind its own disclosure (AU-4). */
export const archivedByName = <T extends { name: string; archived_at: string | null }>(rows: T[]) =>
  sortedByName(rows.filter((r) => r.archived_at));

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

interface Versioned {
  project: Project;
  noun: "form" | "policy";
  /** The page of one by its slug, and its editor. */
  page: (slug: string) => LinkOptions;
  editor: (slug: string) => LinkOptions;
  /** A field after the slug, at `path` in the create's input. */
  after?: { path: string; field: (id: string, problem: string | undefined) => ReactNode };
}

/**
 * The forms or the policies the project's processes may use, its own and the organization's, by
 * name, each a link to its `page`; an organization's whose slug the project's own takes is hidden.
 * New form or New policy, for a reader who may create one in the project, takes a name, a slug, and
 * the field `after` adds, creates it with no version, and opens its editor with focus on its name.
 */
function VersionedSection({
  items,
  ...props
}: Versioned & {
  items: { name: string; slug: string; project_id: string | null; archived_at: string | null }[];
}) {
  const { project, noun, page } = props;
  const title = noun === "form" ? "Forms" : "Policies";
  return (
    <DefinitionSection
      title={title}
      create={
        mayRun(useSession(), `create-${noun}`, project.id) && {
          label: `New ${noun}`,
          form: (close) => <CreateVersioned {...props} onClose={close} />,
        }
      }
      empty={`No ${title.toLowerCase()}`}
      page={{ link: page, heading: `${noun}-heading` }}
      rows={byName(items.filter((r) => bySlugProjectFirst(items, r.slug) === r)).map((r) => ({
        key: r.slug,
        children: scoped(r),
      }))}
      archived={archivedByName(items.filter((r) => bySlugProjectFirst(items, r.slug) === r)).map(
        (r) => ({ key: r.slug, children: scoped(r) }),
      )}
    />
  );
}

function CreateVersioned({
  project,
  noun,
  editor,
  after,
  onClose,
}: Versioned & { onClose: () => void }) {
  const id = useId();
  const navigate = useNavigate();
  const create = useWrite(`create-${noun}`, {
    invalidates: [keys.lists(noun === "form" ? "forms" : "policies")],
  });
  return (
    <NewDefinition
      id={id}
      label={`New ${noun}`}
      act={`Create ${noun}`}
      write={create}
      prefix={noun}
      paths={after ? [after.path] : []}
      after={after?.field(`${id}-${after.path}`, problemAt(create.error, after.path))}
      onClose={onClose}
      onSubmit={(data) => {
        const added = after && String(data.get(after.path) ?? "").trim();
        create.mutate(
          {
            project_id: project.id,
            name: String(data.get("name")),
            slug: String(data.get("slug")),
            ...(after && added ? { [after.path]: added } : {}),
          },
          {
            onSuccess: (created) =>
              navigate(editor("form" in created ? created.form.slug : created.slug)),
          },
        );
      }}
    />
  );
}

export const Forms = ({ project }: { project: Project }) => (
  <VersionedSection
    project={project}
    noun="form"
    items={useSuspenseQuery(formList(project.id)).data.items}
    page={(formSlug) => ({
      to: "/projects/$projectSlug/forms/$formSlug",
      params: { projectSlug: project.slug, formSlug },
    })}
    editor={(formSlug) => ({
      to: "/projects/$projectSlug/forms/$formSlug/edit",
      params: { projectSlug: project.slug, formSlug },
    })}
  />
);

export const Policies = ({ project }: { project: Project }) => (
  <VersionedSection
    project={project}
    noun="policy"
    items={useSuspenseQuery(policyList(project.id)).data.items}
    page={(policySlug) => ({
      to: "/projects/$projectSlug/policies/$policySlug",
      params: { projectSlug: project.slug, policySlug },
    })}
    editor={(policySlug) => ({
      to: "/projects/$projectSlug/policies/$policySlug/edit",
      params: { projectSlug: project.slug, policySlug },
    })}
    after={{
      path: "citation",
      field: (id, problem) => (
        <TextField
          id={id}
          name="citation"
          label="Citation"
          placeholder="Policy 3.1"
          problem={problem}
        />
      ),
    }}
  />
);
