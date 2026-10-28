import { MAX_SLUG_LENGTH } from "@ofrecord/schemas/slug";
import { buttonVariants } from "@ofrecord/ui/components/button";
import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound, useParams } from "@tanstack/react-router";
import { ListTreeIcon } from "lucide-react";
import { RecordList } from "@/components/records/record-list";
import { ProjectPage, projectCrumb, projectPageStates } from "@/components/shell/page-header";
import { tabLink } from "@/components/tab-link";
import { mayRun, useSession } from "@/lib/session";
import { attributeList, type DataObject, objectList, type Project, useProject } from "@/lib/tables";
import { AttributeList } from "./attribute-list";

/** The object a page's address names, with its attributes read; not found when none has its slug. */
export async function loadObject(queryClient: QueryClient, projectId: string, slug: string) {
  const { items } = await queryClient.ensureQueryData(objectList(projectId));
  const object = items.find((o) => o.slug === slug);
  if (!object) throw notFound();
  await queryClient.ensureQueryData(attributeList({ object_id: object.id }));
  return object;
}

/** An object's page at `tab`, as its route loads and shows it: not found for a slug no object has. */
export const objectRoute = (tab: "records" | "attributes") => ({
  // A favourite View of Records opens its list (`view`), as the sidebar links it; `q` is the search.
  validateSearch: (search: Record<string, unknown>): { view?: string; q?: string } => ({
    ...(typeof search.view === "string" && /^[0-9a-f-]{36}$/i.test(search.view)
      ? { view: search.view }
      : {}),
    ...(typeof search.q === "string" && search.q.trim() && search.q.length <= MAX_SLUG_LENGTH
      ? { q: search.q }
      : {}),
  }),
  loader: (match: {
    context: { queryClient: QueryClient; project: Project };
    params: { objectSlug: string };
  }) => loadObject(match.context.queryClient, match.context.project.id, match.params.objectSlug),
  ...projectPageStates(useObjectCrumbs, "This object does not exist"),
  component: function Page() {
    const project = useProject();
    const { objectSlug } = useParams({ strict: false }) as { objectSlug: string };
    return <ObjectPage project={project} slug={objectSlug} tab={tab} />;
  },
});

/** The object a page under it shows, which its route's loader found. */
export const useObject = (project: Project, slug: string) =>
  useSuspenseQuery(objectList(project.id)).data.items.find((o) => o.slug === slug) as DataObject;

/**
 * Where an object's pages sit: under its project, as the project's data, then the object; an
 * organization's object, Party, under the organization, since it is one for every project (OBJ-X5).
 */
export function useObjectCrumbs(project: Project, object?: DataObject) {
  const organization = useSession().organization.name;
  return [
    object && object.project_id === null ? { label: organization } : projectCrumb(project),
    ...(object
      ? [
          {
            label: object.plural_name,
            link: (
              <Link
                to="/projects/$projectSlug/objects/$objectSlug"
                params={{ projectSlug: project.slug, objectSlug: object.slug }}
              />
            ),
          },
        ]
      : []),
  ];
}

/** Whether the reader may change what lives where the object does: its open project, or the organization. */
export function useMayChange(
  project: Project,
  object: DataObject,
  operation: "create-attribute" | "create-record" | "update-record",
) {
  const session = useSession();
  const where = object.project_id ?? undefined;
  return (where === undefined || !project.archived_at) && mayRun(session, operation, where);
}

/**
 * An object's page. Its records are a list in the frame every list has (wave 7, SC-7): the header
 * names the object with its count and offers Attributes, Import, and New record. Its attributes are
 * a reading page under its plural name, with the way back to the records beside them.
 */
export function ObjectPage({
  project,
  slug,
  tab,
}: {
  project: Project;
  slug: string;
  tab: "records" | "attributes";
}) {
  const object = useObject(project, slug);
  const params = { projectSlug: project.slug, objectSlug: object.slug };
  const mayDefine = useMayChange(project, object, "create-attribute");
  const mayCreate = useMayChange(project, object, "create-record");
  const crumbs = useObjectCrumbs(project, object);
  if (tab === "records")
    return (
      <RecordList
        project={project}
        object={object}
        mayCreate={mayCreate}
        frame={{
          // As the case list's: no crumb links, so a phone's header names the list itself.
          crumbs: crumbs.map(({ label }) => ({ label })),
          actions: (
            <Link
              to="/projects/$projectSlug/objects/$objectSlug/attributes"
              params={params}
              className={buttonVariants({ variant: "ghost", size: "sm", touch: true })}
            >
              <ListTreeIcon aria-hidden />
              <span className="max-md:sr-only">Attributes</span>
            </Link>
          ),
        }}
      />
    );
  return (
    <ProjectPage
      crumbs={[...crumbs, { label: "Attributes" }]}
      heading={object.plural_name}
      headingId="object-heading"
    >
      <ObjectTabs object={object} params={params} />
      <AttributeList owner={{ object_id: object.id }} projectId={project.id} editable={mayDefine} />
    </ProjectPage>
  );
}

/**
 * An object's pages as tabs under its heading: its records, its attributes, and its imports
 * (records-lists RL-6, as Pipedrive keeps Import history beside New import).
 */
export function ObjectTabs({
  object,
  params,
}: {
  object: DataObject;
  params: { projectSlug: string; objectSlug: string };
}) {
  return (
    <nav aria-label={object.plural_name} className="-mt-2 flex gap-4 border-b">
      <Link
        to="/projects/$projectSlug/objects/$objectSlug"
        params={params}
        className={tabLink}
        activeOptions={{ exact: true }}
      >
        Records
      </Link>
      <Link
        to="/projects/$projectSlug/objects/$objectSlug/attributes"
        params={params}
        className={tabLink}
      >
        Attributes
      </Link>
      <Link
        to="/projects/$projectSlug/objects/$objectSlug/imports"
        params={params}
        className={tabLink}
        activeOptions={{ exact: true }}
      >
        Imports
      </Link>
    </nav>
  );
}
