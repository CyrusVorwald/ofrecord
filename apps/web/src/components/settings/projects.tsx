import { slugOf } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { useForm } from "@tanstack/react-form";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { NotHere } from "@/components/empty-states";
import { TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { managesProject, mayRun, useSession } from "@/lib/session";
import { type Project, projectCounts, projectList } from "@/lib/tables";
import { useRoundKey, useWrite } from "@/lib/writes";
import { LinkRowMenu } from "./link-row";
import { PROJECT_HEADING } from "./project";
import {
  SECTION_ACTION_KEY,
  SettingsLayout,
  useAskedToOpen,
  useSectionAction,
} from "./settings-layout";

type Counts = Output<"list-project-counts">["items"][number];

/** A project's counts in one line, as Linear's team list counts members: "12 open cases · 2 processes · 5 people". */
export const countsLine = (c: Counts | undefined): string =>
  c
    ? [
        `${c.open_cases} open ${c.open_cases === 1 ? "case" : "cases"}`,
        `${c.processes} ${c.processes === 1 ? "process" : "processes"}`,
        `${c.people} ${c.people === 1 ? "person" : "people"}`,
      ].join(" · ")
    : "";

/**
 * The projects the reader configures (docs/client-architecture.md, Settings): New project in the
 * header, which opens its dialog over the list, then the open projects by name and, under Archived,
 * the rest, each a link to its own page; the keys move through both lists as one.
 */
export function ProjectsPage() {
  const session = useSession();
  const listed = useSuspenseQuery(projectList)
    .data.items.filter((p) => managesProject(session, p.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const open = listed.filter((p) => !p.archived_at);
  const archived = listed.filter((p) => p.archived_at);
  const mayCreate = mayRun(session, "create-project");
  const counts = useQuery(projectCounts).data?.items ?? [];
  const [creating, setCreating] = useAskedToOpen(mayCreate, "open", open.length === 0);
  useSectionAction("Projects", mayCreate, () => setCreating(true));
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
            <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground tabular-nums">
              {countsLine(counts.find((c) => c.project_id === p.id))}
            </span>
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
          <FormDialog
            open={creating}
            onOpenChange={setCreating}
            title="New project"
            size="sm"
            trigger={
              <Button variant="outline" touch aria-keyshortcuts={SECTION_ACTION_KEY.aria}>
                <PlusIcon aria-hidden />
                New project
              </Button>
            }
          >
            <CreateProject onClose={() => setCreating(false)} />
          </FormDialog>
        )
      }
    >
      {listed.length === 0 && !mayCreate && <NotHere title="No projects" level={2} />}
      {open.length > 0 && list(open, "Projects")}
      {archived.length > 0 && (
        <Section title="Archived">{list(archived, "Archived projects")}</Section>
      )}
    </SettingsLayout>
  );
}

/** The slug typed, else the one the name makes. */
const shownSlug = ({ name, slug }: { name: string; slug: string }) =>
  slug || (name.trim() ? slugOf(name, "project") : "");

/**
 * New project: its name and the slug that follows it until typed over. Once created, its page
 * opens if the reader configures it; the server alone checks what was typed.
 */
function CreateProject({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const navigate = useNavigate();
  const create = useWrite("create-project", { invalidates: [keys.lists("projects")] });
  const round = useRoundKey();
  const form = useForm({
    // An empty slug follows the name.
    defaultValues: { name: "", slug: "" },
    onSubmit: ({ value }) =>
      round
        .send((key) =>
          create.mutateAsync({ name: value.name, slug: shownSlug(value) || undefined }, key),
        )
        .then(async (project) => {
          form.reset();
          if (!managesProject(session, project.id)) return onClose();
          await navigate({ to: "/settings/projects/$slug", params: { slug: project.slug } });
          focusShown(document.getElementById(PROJECT_HEADING));
        }),
  });
  const { problems, unshown } = useProblems(create.error, [
    ["name", "new-project-name"],
    ["slug", "new-project-slug"],
  ]);
  return (
    <DialogForm
      form={form}
      label="New project"
      act="Create project"
      pending={create.isPending}
      error={unshown}
    >
      <form.Field name="name">
        {(field) => (
          <TextField
            id="new-project-name"
            label="Name"
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            problem={problems.name}
            aria-required
          />
        )}
      </form.Field>
      <form.Subscribe selector={(state) => shownSlug(state.values)}>
        {(shown) => (
          <form.Field name="slug">
            {(field) => (
              <TextField
                id="new-project-slug"
                label="Slug"
                value={shown}
                onChange={(event) => field.handleChange(event.target.value)}
                problem={problems.slug}
                spellCheck={false}
              />
            )}
          </form.Field>
        )}
      </form.Subscribe>
    </DialogForm>
  );
}
