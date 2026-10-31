import { pluralOf } from "@ofrecord/schemas/plural";
import { useSuspenseQuery } from "@tanstack/react-query";
import { type LinkOptions, useNavigate } from "@tanstack/react-router";
import { useId } from "react";
import { TextField } from "@/components/fields";
import { rowStandard } from "@/components/list-rows";
import { keys } from "@/lib/keys";
import { mayRun, useSession } from "@/lib/session";
import {
  bySlugProjectFirst,
  type DefinitionSummary,
  formList,
  objectList,
  type Project,
  policyList,
} from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import {
  DefinitionSection,
  type ExtraField,
  NewDefinition,
  SummaryLine,
  useSummaries,
} from "./definition-section";

/** A definition's name, then what the authoring index says of it (AU-5). */
const named = (d: { name: string }, summary?: DefinitionSummary) => (
  <>
    <span data-row-title className={`min-w-0 break-words ${rowStandard.title}`}>
      {d.name}
    </span>
    <SummaryLine summary={summary} />
  </>
);

const sortedByName = <T extends { name: string }>(rows: T[]) =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name));
/**
 * The project's own rows, and the organization's that apply here, each by name (SA-10), for a
 * `DefinitionSection` that folds the organization's under one line.
 */
const ownAndInherited = <
  T extends { id: string; name: string; slug: string; project_id: string | null },
>(
  items: T[],
  one: string,
  noun: string,
  summaries?: Map<string, DefinitionSummary>,
) => {
  const row = (d: T) => ({ key: d.slug, name: d.name, children: named(d, summaries?.get(d.id)) });
  return {
    rows: items.filter((d) => d.project_id !== null).map(row),
    inherited: { one, noun, rows: items.filter((d) => d.project_id === null).map(row) },
  };
};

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
          form: (_close, open) => <CreateObject project={project} onCreated={open} />,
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
      {...ownAndInherited(
        byName(useSuspenseQuery(objectList(project.id)).data.items),
        "object",
        "objects",
      )}
    />
  );
}

/** New object: its name, its plural name, and its slug. */
function CreateObject({
  project,
  onCreated,
}: {
  project: Project;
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
      extra={[
        {
          path: "plural_name",
          at: "beside",
          // The plural follows the name until typed, a guess to change (authoring A37).
          follows: (name) => (name.trim() ? pluralOf(name) : ""),
          field: ({ id: fieldId, value, onChange, problem }) => (
            <TextField
              id={fieldId}
              label="Plural name"
              value={value}
              onChange={(event) => onChange(event.target.value)}
              problem={problem}
              aria-required
            />
          ),
        },
      ]}
      onSubmit={({ name, slug, extra }) =>
        create.mutate(
          { project_id: project.id, name, plural_name: extra.plural_name ?? "", slug },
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
  /** A field after the slug, at its `path` in the create's input. */
  after?: ExtraField;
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
  items: {
    id: string;
    name: string;
    slug: string;
    project_id: string | null;
    archived_at: string | null;
  }[];
}) {
  const { project, noun, page } = props;
  const summaries = useSummaries(project.id);
  const title = noun === "form" ? "Forms" : "Policies";
  return (
    <DefinitionSection
      title={title}
      create={
        mayRun(useSession(), `create-${noun}`, project.id) && {
          label: `New ${noun}`,
          form: () => <CreateVersioned {...props} />,
        }
      }
      empty={`No ${title.toLowerCase()}`}
      page={{ link: page, heading: `${noun}-heading` }}
      archived={archivedByName(items.filter((r) => bySlugProjectFirst(items, r.slug) === r)).map(
        (r) => ({ key: r.slug, name: r.name, children: named(r) }),
      )}
      {...ownAndInherited(
        byName(items.filter((r) => bySlugProjectFirst(items, r.slug) === r)),
        noun,
        title.toLowerCase(),
        summaries,
      )}
    />
  );
}

function CreateVersioned({ project, noun, editor, after }: Versioned) {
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
      extra={after ? [after] : []}
      onSubmit={({ name, slug, extra }) => {
        const added = after && (extra[after.path] ?? "").trim();
        create.mutate(
          {
            project_id: project.id,
            name,
            slug,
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
      at: "after",
      field: ({ id, value, onChange, problem }) => (
        <TextField
          id={id}
          label="Citation"
          placeholder="Policy 3.1"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          problem={problem}
        />
      ),
    }}
  />
);
