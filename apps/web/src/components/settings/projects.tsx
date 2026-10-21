import { Button } from "@ofrecord/ui/components/button";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useRef } from "react";
import { NotHere } from "@/components/empty-states";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { focusShown } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { managesProject, mayRun, useSession } from "@/lib/session";
import { type Project, projectList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { NewDefinition } from "./definition-section";
import { LinkRowMenu } from "./link-row";
import { PROJECT_HEADING } from "./project";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useAskedToOpen,
  useSectionAction,
} from "./settings-layout";

/**
 * The projects the reader configures (docs/client-architecture.md, Settings): New project in the
 * header, then the open projects by name and, under Archived, the rest, each a link to its own
 * page; the keys move through both lists as one.
 */
export function ProjectsPage() {
  const session = useSession();
  const listed = useSuspenseQuery(projectList)
    .data.items.filter((p) => managesProject(session, p.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const open = listed.filter((p) => !p.archived_at);
  const archived = listed.filter((p) => p.archived_at);
  const mayCreate = mayRun(session, "create-project");
  const [creating, setCreating] = useAskedToOpen(mayCreate, "open", open.length === 0);
  useSectionAction("Projects", mayCreate, () => setCreating(true));
  const newProject = useRef<HTMLButtonElement>(null);
  const closeCreate = () => {
    setCreating(false);
    newProject.current?.focus();
  };
  const { itemProps } = useListNavigation(
    [...open, ...archived].map((p) => p.slug),
    undefined,
    false,
    { primary: true },
  );
  const list = (projects: Project[], label: string) => (
    <ListGroup name={label} layout="plain">
      {projects.map((p) => (
        <LinkRowMenu key={p.id} label={p.name} href={`/settings/projects/${p.slug}`}>
          <ListRow
            layout="plain"
            render={<Link to="/settings/projects/$slug" params={{ slug: p.slug }} />}
            {...itemProps(p.slug)}
            className="flex-nowrap max-md:min-h-11"
          >
            <span className="min-w-0 truncate font-medium">{p.name}</span>
            <span className="min-w-0 truncate text-muted-foreground max-md:hidden">{p.slug}</span>
          </ListRow>
        </LinkRowMenu>
      ))}
    </ListGroup>
  );
  return (
    <SettingsLayout
      section="Projects"
      actions={
        mayCreate && (
          <Button
            ref={newProject}
            variant="outline"
            touch
            aria-expanded={creating}
            aria-keyshortcuts={SECTION_ACTION_KEY.aria}
            onClick={() => setCreating(true)}
          >
            <PlusIcon aria-hidden />
            New project
          </Button>
        )
      }
    >
      {mayCreate && creating && <CreateProject onClose={closeCreate} />}
      {listed.length === 0 && !mayCreate && <NotHere title="No projects" level={2} />}
      {open.length > 0 && list(open, "Projects")}
      {archived.length > 0 && (
        <Section title="Archived">{list(archived, "Archived projects")}</Section>
      )}
    </SettingsLayout>
  );
}

/** New project: its name and slug. Once created, its page opens if the reader configures it. */
function CreateProject({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const navigate = useNavigate();
  const create = useWrite("create-project", { invalidates: [keys.lists("projects")] });
  return (
    <NewDefinition
      label="New project"
      prefix="project"
      act="Create project"
      write={create}
      onClose={onClose}
      onSubmit={(data) =>
        create.mutate(
          { name: String(data.get("name")), slug: String(data.get("slug")) || undefined },
          {
            onSuccess: async (project) => {
              if (!managesProject(session, project.id)) return onClose();
              await navigate({ to: "/settings/projects/$slug", params: { slug: project.slug } });
              focusShown(document.getElementById(PROJECT_HEADING));
            },
          },
        )
      }
    />
  );
}
