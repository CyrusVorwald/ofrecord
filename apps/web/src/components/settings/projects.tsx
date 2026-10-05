import { Button } from "@ofrecord/ui/components/button";
import { Item } from "@ofrecord/ui/components/item";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { type FormEvent, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { NoMatches } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { useListNavigation } from "@/hooks/use-list-navigation";
import { focusShown } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { managesProject, mayRun, useSession } from "@/lib/session";
import { type Project, projectList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { atNameOrSlug, NameAndSlug } from "./fields";
import { SettingsLayout } from "./settings-layout";

/**
 * The projects the reader configures (docs/client-architecture.md, Settings): New project in the
 * header, then the open projects by name and, under Archived, the rest, each a link to its own
 * page; the keys move through both lists as one.
 */
export function ProjectsPage() {
  const session = useSession();
  const navigate = useNavigate();
  const listed = useSuspenseQuery(projectList)
    .data.items.filter((p) => managesProject(session, p.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const open = listed.filter((p) => !p.archived_at);
  const archived = listed.filter((p) => p.archived_at);
  const mayCreate = mayRun(session, "create-project");
  const [creating, setCreating] = useState(open.length === 0);
  const newProject = useRef<HTMLButtonElement>(null);
  const closeCreate = () => {
    setCreating(false);
    newProject.current?.focus();
  };
  const { itemProps } = useListNavigation(
    [...open, ...archived].map((p) => p.id),
    (id) => {
      const slug = listed.find((p) => p.id === id)?.slug;
      if (slug) void navigate({ to: "/settings/projects/$slug", params: { slug } });
    },
  );
  const list = (projects: Project[], label: string) => (
    <ul aria-label={label} className="-mx-3 flex flex-col">
      {projects.map((p) => (
        <li key={p.id}>
          <Item
            render={<Link to="/settings/projects/$slug" params={{ slug: p.slug }} />}
            {...itemProps(p.id)}
            className="flex-nowrap max-md:min-h-11"
          >
            <span className="min-w-0 truncate font-medium">{p.name}</span>
            <span className="min-w-0 truncate text-muted-foreground max-md:hidden">{p.slug}</span>
          </Item>
        </li>
      ))}
    </ul>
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
            onClick={() => setCreating(true)}
          >
            <PlusIcon aria-hidden />
            New project
          </Button>
        )
      }
    >
      {mayCreate && creating && <CreateProject onClose={closeCreate} />}
      {listed.length === 0 && !mayCreate && <NoMatches title="No projects" />}
      {open.length > 0 && list(open, "Projects")}
      {archived.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">Archived</h2>
          {list(archived, "Archived projects")}
        </section>
      )}
    </SettingsLayout>
  );
}

/** New project: its name and slug. Once created, its page opens if the reader configures it. */
function CreateProject({ onClose }: { onClose: () => void }) {
  const id = useId();
  const session = useSession();
  const navigate = useNavigate();
  const create = useWrite("create-project", { invalidates: [keys.lists("projects")] });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    create.mutate(
      { name: String(data.get("name")), slug: String(data.get("slug")) || undefined },
      {
        onSuccess: async (project) => {
          if (!managesProject(session, project.id)) return onClose();
          await navigate({ to: "/settings/projects/$slug", params: { slug: project.slug } });
          focusShown(document.getElementById("project-heading"));
        },
      },
    );
  };
  return (
    <form
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => event.key === "Escape" && onClose()}
      aria-label="New project"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <NameAndSlug id={id} error={create.error} prefix="project" />
        <div className="flex gap-2">
          <CommandButton type="submit" touch pending={create.isPending}>
            Create project
          </CommandButton>
          <Button variant="ghost" touch onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
      {create.error && !atNameOrSlug(create.error) && <ErrorMessage error={create.error} />}
    </form>
  );
}
