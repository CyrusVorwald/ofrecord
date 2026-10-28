import type { FormSchema } from "@ofrecord/schemas";
import { ScrollStrip } from "@ofrecord/ui/components/scroll-strip";
import { type QueryClient, useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound, useNavigate } from "@tanstack/react-router";
import { useDefinitionLifecycle, useEditFromVersion } from "@/components/definition-lifecycle";
import { CompareVersions, formComparison } from "@/components/process/compare-versions";
import { Changes } from "@/components/process/report";
import { Section } from "@/components/section";
import { ProjectPage, useDefinitionCrumbs } from "@/components/shell/page-header";
import { tabLink, textLink } from "@/components/tab-link";
import {
  columns,
  OtherDrafts,
  useDefines,
  useEditEntry,
  useSaveRefusal,
} from "@/components/version-editor";
import {
  CurrentVersionLink,
  restoredFacts,
  savedFacts,
  VersionSection,
  VersionsList,
} from "@/components/versions-list";
import type { Session } from "@/lib/session";
import {
  type Attribute,
  attributeList,
  bySlugProjectFirst,
  type FormRow,
  type FormVersion,
  formDetail,
  formList,
  formVersionList,
  type ProcessListItem,
  type Project,
  processList,
} from "@/lib/tables";
import { loadKeptDraft } from "@/lib/version-drafts";
import { FieldSummary } from "./field-card";
import { FormPreview } from "./form-preview";

/** The open processes that take the form in by its slug, whose objects its fields may save to. */
const takersOf = (processes: ProcessListItem[], slug: string) =>
  processes.filter((p) => p.intake === slug && !p.archived_at);
const objectsOf = (takers: ProcessListItem[]) => [...new Set(takers.map((p) => p.object_id))];

/**
 * What a form's pages read, found by its slug among the Project's forms: its versions, and the
 * attributes of the objects its fields may save to. Not found for a slug no form has.
 */
export async function loadFormPage(queryClient: QueryClient, projectId: string, slug: string) {
  const [{ items }, processes] = await Promise.all([
    queryClient.ensureQueryData(formList(projectId)),
    queryClient.ensureQueryData(processList(projectId)),
  ]);
  const form = bySlugProjectFirst(items, slug);
  if (!form) throw notFound();
  const [versions] = await Promise.all([
    queryClient.ensureQueryData(formVersionList(form.id)),
    queryClient.ensureQueryData(formDetail(form.id)),
    ...objectsOf(takersOf(processes.items, slug)).map((id) =>
      queryClient.ensureQueryData(attributeList({ object_id: id })),
    ),
  ]);
  return { form, versions: versions.items };
}

/** A form's page's and its editor's loader: the form, and the reader's own draft of it. */
export const formLoader = ({
  context: { queryClient, project, session },
  params,
}: {
  context: { queryClient: QueryClient; project: Project; session: Session };
  params: { formSlug: string };
}) =>
  loadFormPage(queryClient, project.id, params.formSlug).then(({ form }) =>
    loadKeptDraft(queryClient, session, "form", form),
  );

/**
 * Found by the loader: the form, its versions newest first, the processes that take it in, and
 * where its fields may save.
 */
export function useForm(project: Project, slug: string) {
  const form = bySlugProjectFirst(
    useSuspenseQuery(formList(project.id)).data.items,
    slug,
  ) as FormRow;
  const versions = [...useSuspenseQuery(formVersionList(form.id)).data.items].reverse();
  const takers = takersOf(useSuspenseQuery(processList(project.id)).data.items, slug);
  const lists = useSuspenseQueries({
    queries: objectsOf(takers).map((id) => attributeList({ object_id: id })),
  }).map((q) => q.data.items.filter((a) => !a.archived_at && !a.is_multi_value));
  // A field saves only to an attribute each of those objects has, as start-case writes it to each.
  const targets = (lists[0] ?? []).filter((a) =>
    lists.every((l) => l.some((b) => b.slug === a.slug)),
  );
  const params = { projectSlug: project.slug, formSlug: form.slug };
  const link = <Link to="/projects/$projectSlug/forms/$formSlug" params={params} />;
  return { form, versions, takers, targets, params, crumb: { name: form.name, link } };
}

/** What a version changed, a sentence each, or "No changes" (AU-10). */
const FormVersionChanges = ({ version }: { version: FormVersion }) =>
  version.changes.length ? <Changes changes={version.changes} /> : <p>No changes</p>;

/**
 * "Used by Purchase request", each process that takes the form in or asks for it a link to its
 * page (AU-10), so the form says where it is used, not only its editor; nothing while none does.
 */
function UsedBy({ project, formId }: { project: Project; formId: string }) {
  const users = useSuspenseQuery(formDetail(formId)).data.used_by.filter(
    (u) => u.project_id === project.id,
  );
  if (!users.length) return null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-muted-foreground">
      <span>Used by</span>
      {users.map((u, i) => (
        <span key={u.process_id}>
          <Link
            to="/projects/$projectSlug/processes/$processSlug"
            params={{ projectSlug: project.slug, processSlug: u.slug }}
            className={`${textLink} text-foreground`}
          >
            {u.name}
          </Link>
          {u.use === "asked" ? " (asked during a case)" : ""}
          {i < users.length - 1 ? "," : ""}
        </span>
      ))}
    </p>
  );
}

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
    <FormPreview schema={schema} attributes={targets} level={3} />
  </div>
);

/**
 * A form (docs/client-architecture.md, Forms): its current version read-only, its fields beside
 * the form as a requester sees it, then every version newest first; Edit for whoever may save one.
 */
export function FormPage({
  project,
  slug,
  tab = "fields",
}: {
  project: Project;
  slug: string;
  /** Fields, the default, or Versions, each its own address as the process page's tabs (A25). */
  tab?: "fields" | "versions";
}) {
  const navigate = useNavigate();
  const { form, versions, targets, params, crumb } = useForm(project, slug);
  const current = versions.find((v) => v.id === form.current_version_id);
  const editable = useSaveRefusal(project, form, "form") === null;
  const lifecycle = useDefinitionLifecycle({
    kind: "form",
    headingId: "form-heading",
    row: form,
    projectId: project.id,
    editable: useDefines(project, form, "form"),
  });
  const edit = useEditEntry({
    editable,
    kind: "form",
    id: form.id,
    group: "Form",
    label: "Edit form",
    link: (p) => <Link to="/projects/$projectSlug/forms/$formSlug/edit" params={params} {...p} />,
    open: () => navigate({ to: "/projects/$projectSlug/forms/$formSlug/edit", params }),
  });
  return (
    <ProjectPage
      crumbs={useDefinitionCrumbs(project, crumb)}
      heading={form.name}
      headingId="form-heading"
      headingEditor={lifecycle.heading}
      subtitle={
        <>
          <UsedBy project={project} formId={form.id} />
          <OtherDrafts kind="form" id={form.id} enabled={editable} />
        </>
      }
      actions={
        <>
          {edit}
          {lifecycle.menu}
        </>
      }
    >
      {lifecycle.panel}
      <ScrollStrip render={<nav aria-label="Form" />} className="-mt-2 items-center gap-4 border-b">
        <Link
          to="/projects/$projectSlug/forms/$formSlug"
          params={params}
          activeOptions={{ exact: true }}
          aria-current={tab === "fields" ? "page" : undefined}
          className={`${tabLink} shrink-0`}
        >
          Fields
        </Link>
        <Link
          to="/projects/$projectSlug/forms/$formSlug/versions"
          params={params}
          aria-current={tab === "versions" ? "page" : undefined}
          className={`${tabLink} shrink-0`}
        >
          Versions
        </Link>
      </ScrollStrip>
      {!current ? (
        <p className="text-muted-foreground">
          No version yet.{editable && " Edit adds its fields."}
        </p>
      ) : tab === "fields" ? (
        <VersionSection number={current.version_number}>
          <FormFields schema={current.schema} targets={targets} />
        </VersionSection>
      ) : (
        <VersionsList
          level={2}
          versions={versions}
          currentId={form.current_version_id}
          link={(v, p) => (
            <Link
              to="/projects/$projectSlug/forms/$formSlug/versions/$number"
              params={{ ...params, number: String(v.version_number) }}
              {...p}
            />
          )}
          facts={savedFacts}
          detail={(v) => <FormVersionChanges version={v} />}
        />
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
  const { form, versions, targets, params, crumb } = useForm(project, slug);
  const version = versions.find((v) => v.version_number === number) as FormVersion;
  const current = versions.find((v) => v.id === form.current_version_id);
  const navigate = useNavigate();
  const editable = useSaveRefusal(project, form, "form") === null;
  const restore = useEditFromVersion({
    kind: "form",
    id: form.id,
    number,
    editable: editable && version !== current,
    open: (search) =>
      void navigate({ to: "/projects/$projectSlug/forms/$formSlug/edit", params, search }),
  });
  return (
    <ProjectPage
      crumbs={useDefinitionCrumbs(project, crumb, `Version ${number}`)}
      heading={form.name}
      headingId="form-heading"
      actions={restore.action}
    >
      {restore.confirm}
      <VersionSection
        number={number}
        facts={[...savedFacts(version), ...restoredFacts(version, versions)]}
      >
        {current && current !== version && (
          <CurrentVersionLink
            number={current.version_number}
            link={(p) => (
              <Link to="/projects/$projectSlug/forms/$formSlug" params={params} {...p} />
            )}
          />
        )}
        <Section title="What changed" level={3}>
          <FormVersionChanges version={version} />
        </Section>
        {versions.length > 1 && (
          <CompareVersions
            comparison={formComparison(form.id)}
            version={version}
            versions={versions}
            currentId={form.current_version_id}
          />
        )}
        <FormFields schema={version.schema} targets={targets} />
      </VersionSection>
    </ProjectPage>
  );
}
