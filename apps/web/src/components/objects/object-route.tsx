import { type QueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, notFound } from "@tanstack/react-router";
import { projectCrumb, projectPageStates } from "@/components/shell/page-header";
import { useSession } from "@/lib/session";
import { attributeList, type DataObject, objectList, type Project, views } from "@/lib/tables";

// What an object's routes share, apart from its pages' components, so each route file writes its
// options as a literal the router's splitter can split (quality web.md G-2): the object a page's
// address names, the Views its records list reads first, and where its pages sit.

/** The saved Views of an Object's Records, as its list's tabs show them. */
export const recordViews = (projectId: string, objectId: string) =>
  views.listOptions({ project_id: projectId, target: "records", object_id: objectId, limit: 200 });

/**
 * The object a page's address names, with its attributes read, and the Views of its records when
 * the address names one, so the list opens with the View's filter; not found when no object has
 * the slug.
 */
export async function loadObject(
  queryClient: QueryClient,
  projectId: string,
  slug: string,
  view?: string,
) {
  const { items } = await queryClient.ensureQueryData(objectList(projectId));
  const object = items.find((o) => o.slug === slug);
  if (!object) throw notFound();
  await Promise.all([
    queryClient.ensureQueryData(attributeList({ object_id: object.id })),
    view ? queryClient.ensureQueryData(recordViews(projectId, object.id)) : undefined,
  ]);
  return object;
}

/** An object's page's loader, as each of its route files names it: the object its address names. */
export const objectLoader = ({
  context,
  params,
}: {
  context: { queryClient: QueryClient; project: Project };
  params: { objectSlug: string };
}) => loadObject(context.queryClient, context.project.id, params.objectSlug);

/** The object's page while it loads, and when no object has its slug. */
export const objectStates = () => projectPageStates(useObjectCrumbs, "This object does not exist");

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
