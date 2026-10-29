import { buttonVariants } from "@ofrecord/ui/components/button";
import { Link } from "@tanstack/react-router";
import { ListTreeIcon } from "lucide-react";
import { RecordList } from "@/components/records/record-list";
import { ProjectPage } from "@/components/shell/page-header";
import { tabLink } from "@/components/tab-link";
import { mayRun, useSession } from "@/lib/session";
import type { DataObject, Project } from "@/lib/tables";
import { AttributeList } from "./attribute-list";
import { useObject, useObjectCrumbs } from "./object-route";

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
  const mayEdit = useMayChange(project, object, "update-record");
  const crumbs = useObjectCrumbs(project, object);
  if (tab === "records")
    return (
      <RecordList
        project={project}
        object={object}
        mayCreate={mayCreate}
        mayEdit={mayEdit}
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
