import { useSuspenseQuery } from "@tanstack/react-query";
import { ProjectPage, projectCrumb } from "@/components/shell/page-header";
import { mayRun, useSession } from "@/lib/session";
import { type DataObject, objectList, type Project } from "@/lib/tables";
import { AttributeList } from "./attribute-list";

/** Where an object's page sits: under its project, as the project's data, then the object. */
export const useObjectCrumbs = (project: Project, object?: DataObject) => [
  projectCrumb(project),
  ...(object ? [{ label: object.name }] : []),
];

export function ObjectPage({ project, slug }: { project: Project; slug: string }) {
  // Found by the loader, which answers not found for a slug no object has.
  const object = useSuspenseQuery(objectList(project.id)).data.items.find(
    (o) => o.slug === slug,
  ) as DataObject;
  const where = object.project_id ?? undefined;
  const editable =
    (where === undefined || !project.archived_at) &&
    mayRun(useSession(), "create-attribute", where);
  return (
    <ProjectPage
      crumbs={useObjectCrumbs(project, object)}
      heading={object.name}
      headingId="object-heading"
    >
      <AttributeList owner={{ object_id: object.id }} projectId={project.id} editable={editable} />
    </ProjectPage>
  );
}
