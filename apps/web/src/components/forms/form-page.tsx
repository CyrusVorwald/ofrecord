import type { FormSchema } from "@ofrecord/schemas";
import { type QueryClient, useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import { Section } from "@/components/section";
import { ProjectPage, useProjectCrumbs } from "@/components/shell/page-header";
import { columns, useEditEntry } from "@/components/version-editor";
import { savedFacts, VersionSection, VersionsList } from "@/components/versions-list";
import { mayRun, useSession } from "@/lib/session";
import {
  type Attribute,
  attributeList,
  type FormRow,
  type FormVersion,
  formList,
  formVersionList,
  type ProcessListItem,
  type Project,
  processList,
} from "@/lib/tables";
import { FieldSummary } from "./field-card";
import { FormPreview } from "./form-preview";

/** The objects of the open processes that take the form in by its slug, where its fields may save. */
const intakeObjects = (processes: ProcessListItem[], slug: string) => [
  ...new Set(processes.filter((p) => p.intake === slug && !p.archived_at).map((p) => p.object_id)),
];

/**
 * What a form's pages read, found by its slug among the Project's forms: its versions, and the
 * attributes of the objects its fields may save to. Not found for a slug no form has.
 */
export async function loadFormPage(queryClient: QueryClient, projectId: string, slug: string) {
  const [{ items }, processes] = await Promise.all([
    queryClient.ensureQueryData(formList(projectId)),
    queryClient.ensureQueryData(processList(projectId)),
  ]);
  const form = items.find((f) => f.slug === slug);
  if (!form) throw notFound();
  const [versions] = await Promise.all([
    queryClient.ensureQueryData(formVersionList(form.id)),
    ...intakeObjects(processes.items, slug).map((id) =>
      queryClient.ensureQueryData(attributeList({ object_id: id })),
    ),
  ]);
  return { form, versions: versions.items };
}

/** Found by the loader: the form, its versions newest first, and where its fields may save. */
export function useForm(project: Project, slug: string) {
  const form = useSuspenseQuery(formList(project.id)).data.items.find(
    (f) => f.slug === slug,
  ) as FormRow;
  const versions = [...useSuspenseQuery(formVersionList(form.id)).data.items].reverse();
  const objects = intakeObjects(useSuspenseQuery(processList(project.id)).data.items, slug);
  const lists = useSuspenseQueries({
    queries: objects.map((id) => attributeList({ object_id: id })),
  }).map((q) => q.data.items.filter((a) => !a.archived_at && !a.is_multi_value));
  // A field saves only to an attribute each of those objects has, as start-case writes it to each.
  const targets = (lists[0] ?? []).filter((a) =>
    lists.every((l) => l.some((b) => b.slug === a.slug)),
  );
  return { form, versions, targets, params: { projectSlug: project.slug, formSlug: form.slug } };
}

/** Where a form's pages sit: under its project's settings, then the form, then `last` when given. */
export const useFormCrumbs = (project: Project, form?: FormRow, last?: string) =>
  useProjectCrumbs(project, [
    form && {
      label: form.name,
      link: (
        <Link
          to="/projects/$projectSlug/forms/$formSlug"
          params={{ projectSlug: project.slug, formSlug: form.slug }}
        />
      ),
    },
    last && { label: last },
  ]);

/** A version's fields as cards that do not open, beside the form as a requester sees it. */
const FormFields = ({ schema, targets }: { schema: FormSchema; targets: Attribute[] }) => (
  <div className={columns}>
    <Section title="Fields" level={3} className="flex min-w-0 flex-col gap-2 xl:flex-1">
      <ul aria-label="Fields" className="flex flex-col gap-2">
        {schema.fields.map((f) => (
          <li key={f.slug} className="rounded-lg border px-3 py-2.5">
            <FieldSummary field={f} targets={targets} />
          </li>
        ))}
      </ul>
    </Section>
    <FormPreview schema={schema} level={3} />
  </div>
);

/** Whether the reader may save the form's versions: where it lives, open, with the permission. */
export const useEditable = (project: Project, form: FormRow) =>
  (form.project_id === null || !project.archived_at) &&
  mayRun(useSession(), "save-form-version", form.project_id ?? undefined);

/**
 * A form (docs/client-architecture.md, Forms): its current version read-only, its fields beside
 * the form as a requester sees it, then every version newest first; Edit for whoever may save one.
 */
export function FormPage({ project, slug }: { project: Project; slug: string }) {
  const navigate = useNavigate();
  const { form, versions, targets, params } = useForm(project, slug);
  const current = versions.find((v) => v.id === form.current_version_id);
  const editable = useEditable(project, form);
  const edit = useEditEntry({
    editable,
    kind: "form",
    id: form.id,
    group: "Form",
    label: "Edit form",
    link: <Link to="/projects/$projectSlug/forms/$formSlug/edit" params={params} />,
    open: () => navigate({ to: "/projects/$projectSlug/forms/$formSlug/edit", params }),
  });
  return (
    <ProjectPage
      crumbs={useFormCrumbs(project, form)}
      heading={form.name}
      headingId="form-heading"
      actions={edit}
    >
      {current ? (
        <VersionSection number={current.version_number}>
          <FormFields schema={current.schema} targets={targets} />
          <VersionsList
            versions={versions}
            currentId={form.current_version_id}
            link={(v) => (
              <Link
                to="/projects/$projectSlug/forms/$formSlug/versions/$number"
                params={{ ...params, number: String(v.version_number) }}
              />
            )}
            facts={savedFacts}
          />
        </VersionSection>
      ) : (
        <p className="text-muted-foreground">
          No version yet.{editable && " Edit adds its fields."}
        </p>
      )}
    </ProjectPage>
  );
}

/** A version by its number, read-only, with the way to the current one when it is earlier. */
export function FormVersionPage({
  project,
  slug,
  number,
}: {
  project: Project;
  slug: string;
  number: number;
}) {
  const { form, versions, targets, params } = useForm(project, slug);
  const version = versions.find((v) => v.version_number === number) as FormVersion;
  const current = versions.find((v) => v.id === form.current_version_id);
  return (
    <ProjectPage
      crumbs={useFormCrumbs(project, form, `Version ${number}`)}
      heading={form.name}
      headingId="form-heading"
    >
      <VersionSection number={number} facts={savedFacts(version)}>
        {current && current !== version && (
          <Link
            to="/projects/$projectSlug/forms/$formSlug"
            params={params}
            className="self-start underline underline-offset-4 max-md:py-3"
          >
            Current version: {current.version_number}
          </Link>
        )}
        <FormFields schema={version.schema} targets={targets} />
      </VersionSection>
    </ProjectPage>
  );
}
