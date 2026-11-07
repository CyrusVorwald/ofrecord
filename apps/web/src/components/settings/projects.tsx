import type { PermissionName } from "@ofrecord/schemas/lists";
import { operations } from "@ofrecord/schemas/operations";
import { slugOf } from "@ofrecord/schemas/slug";
import { Button } from "@ofrecord/ui/components/button";
import { Collapsible, CollapsibleContent } from "@ofrecord/ui/components/collapsible";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { DisclosureTrigger } from "@/components/disclosure-trigger";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { Select, selectOptions, TextField, useProblems } from "@/components/fields";
import { DialogForm, FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { Section } from "@/components/section";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import { focusShown } from "@/lib/focus";
import { counted } from "@/lib/format";
import { keys } from "@/lib/keys";
import { byName } from "@/lib/order";
import { managesProject, mayRun, type Session, useSession } from "@/lib/session";
import { type Project, projectCounts, projectList, roleList, templateList } from "@/lib/tables";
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
        counted(c.open_cases, "open case"),
        counted(c.processes, "process", "processes"),
        counted(c.people, "person", "people"),
      ].join(" · ")
    : "";

/**
 * The projects the reader configures (docs/client/settings.md, Settings): New project in the
 * header, which opens its dialog over the list, then the open projects by name and, under Archived,
 * the rest, each a link to its own page; the keys move through both lists as one.
 */
export function ProjectsPage() {
  const session = useSession();
  const listed = useSuspenseQuery(projectList)
    .data.items.filter((p) => managesProject(session, p.id))
    .sort((a, b) => byName(a.name, b.name));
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
            className={`flex-nowrap ${rowStandard.one}`}
          >
            <span data-row-title className={`min-w-0 truncate ${rowStandard.title}`}>
              {p.name}
            </span>
            <span className={`ml-auto min-w-0 truncate tabular-nums ${rowStandard.meta}`}>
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

/** Whether the reader may start a project from a template: what enabling one takes, across the organization. */
const startsFromTemplates = (session: Session) =>
  (["org.definitions.manage", "project.definitions.manage"] satisfies PermissionName[]).every((p) =>
    session.permissions.organization.includes(p),
  );

/**
 * New project (admin walkthrough 5.1, 5.2, 5.5): its name, its address filled from it under More,
 * and, for who may enable templates, what it starts from, each template with what it is for and
 * Blank last. A template is installed the one way one is (review S4): `create-project`, then
 * `enable-template`, with what enabling asks, Who reviews, the fallback a template's reviews ask
 * for, and its irreversible sentence. Made from a template, its cases page opens; Blank, its
 * settings, if the reader configures it. Both steps hold the dialog; a template refused keeps it
 * open on why, the project made and said so, and its act then installs only. The server alone
 * checks what was typed.
 */
function CreateProject({ onClose }: { onClose: () => void }) {
  const session = useSession();
  const navigate = useNavigate();
  const create = useWrite("create-project", { invalidates: [keys.lists("projects")] });
  const enable = useWrite("enable-template", {
    invalidates: [keys.lists("processes"), keys.lists("templates"), keys.lists("roles")],
  });
  const round = useRoundKey();
  const offersTemplates = startsFromTemplates(session);
  // Read before the dialog opens (the Projects route), so the list never lands under the pointer.
  const templates = useQuery({ ...templateList(), enabled: offersTemplates }).data?.items ?? [];
  const known = useQuery({ ...roleList, enabled: offersTemplates }).data?.items.map((r) => r.name);
  const [more, setMore] = useState(false);
  // The project once made, while its template still waits to be installed: sending again then
  // installs only, so a refused install never makes a second project (review R2-S1).
  const [made, setMade] = useState<Project>();
  const done = () => {
    form.reset();
    setMade(undefined);
  };
  const form = useForm({
    // An empty slug follows the name; Blank starts from nothing; no fallback is chosen for them.
    defaultValues: { name: "", slug: "", template: "", fallback: "" },
    onSubmit: async ({ value }) => {
      const project =
        made ??
        (await round.send((key) =>
          create.mutateAsync({ name: value.name, slug: shownSlug(value) || undefined }, key),
        ));
      setMade(project);
      if (value.template) {
        // Refused, the dialog stays open on its reason, the project made and said so.
        const installed = await enable
          .mutateAsync({
            project_id: project.id,
            template: value.template,
            ...(value.fallback ? { fallback_role: value.fallback } : {}),
          })
          .then(
            () => true,
            () => false,
          );
        if (!installed) return;
        done();
        // Leaving Settings closes the dialog with the page, so it is not closed first: closing
        // writes the address, which would take the person back here.
        await navigate({
          to: "/projects/$projectSlug/cases",
          params: { projectSlug: project.slug },
        });
        return;
      }
      done();
      if (!managesProject(session, project.id)) return onClose();
      await navigate({ to: "/settings/projects/$slug", params: { slug: project.slug } });
      focusShown(document.getElementById(PROJECT_HEADING));
    },
  });
  const { problems, unshown } = useProblems(create.error, [
    ["name", "new-project-name"],
    ["slug", "new-project-slug"],
  ]);
  // A problem with the address opens it, and it stays open while it is fixed.
  const slugProblem = !!problems.slug;
  useEffect(() => {
    if (slugProblem) setMore(true);
  }, [slugProblem]);
  const chosen = useStore(form.store, (state) =>
    templates.find((t) => t.slug === state.values.template),
  );
  return (
    <DialogForm
      form={form}
      label="New project"
      // Once made, the act follows Start from: install the template chosen, or open the project.
      act={made ? (chosen ? "Enable template" : "Open project") : "Create project"}
      // Both steps hold the dialog: nothing but their answer closes it (review R2-S1).
      pending={create.isPending || enable.isPending}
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
            // The project is made: its name and address are its own now (review R3-N1).
            disabled={made !== undefined}
            aria-required
          />
        )}
      </form.Field>
      {offersTemplates && templates.length > 0 && (
        <form.Field name="template">
          {(field) => (
            <fieldset className="flex min-w-0 flex-col gap-1">
              <legend className="mb-1 text-sm font-medium">Start from</legend>
              {[
                ...templates.map((t) => ({ value: t.slug, name: t.name, about: t.description })),
                {
                  value: "",
                  name: "Blank",
                  about: "No process yet. Add one or enable a template later.",
                },
              ].map((t, at) => (
                <label
                  key={t.value || "blank"}
                  htmlFor={at === 0 ? "new-project-template" : `new-project-template-${at}`}
                  className="flex cursor-pointer gap-2 rounded-md px-1 py-1.5 hover:bg-muted has-checked:bg-muted pointer-coarse:min-h-11"
                >
                  <input
                    id={at === 0 ? "new-project-template" : `new-project-template-${at}`}
                    type="radio"
                    name="new-project-template"
                    value={t.value}
                    checked={field.state.value === t.value}
                    onChange={() => field.handleChange(t.value)}
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                  />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-sm">{t.name}</span>
                    <span className="text-xs text-muted-foreground">{t.about}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
        </form.Field>
      )}
      {chosen && (
        <div className="flex flex-col gap-2 text-sm">
          {chosen.who_reviews && (
            <p>
              <span className="font-medium">Who reviews?</span> {chosen.who_reviews}
            </p>
          )}
          {chosen.asks_fallback && (
            <form.Field name="fallback">
              {(field) => (
                <Select
                  id="new-project-fallback"
                  label="If no one else may decide"
                  value={field.state.value}
                  onChange={field.handleChange}
                  description="Asked when separation of duties leaves no one else to review or approve, as when the person who started a case is its only reviewer."
                >
                  <NativeSelectOption value="">Wait for someone</NativeSelectOption>
                  {selectOptions(
                    [...new Set([...chosen.installs.roles, ...(known ?? [])])].map((r) => [r, r]),
                  )}
                </Select>
              )}
            </form.Field>
          )}
          <p className="text-muted-foreground">
            {operations["enable-template"].confirmation.replace("{template}", chosen.name)}
          </p>
          {made && enable.error && <ErrorMessage error={enable.error} />}
        </div>
      )}
      {made && (
        <p role="status" className="text-sm">
          {made.name} is made. Its template is not enabled yet.
        </p>
      )}
      {/* The address is filled in from the name, so it waits under More, as a new definition's does; a problem with it opens it. */}
      <Collapsible
        open={more || slugProblem}
        onOpenChange={setMore}
        className="flex flex-col gap-4"
      >
        <form.Subscribe selector={(state) => shownSlug(state.values)}>
          {(shown) => (
            <DisclosureTrigger>{shown ? `Address: ${shown}` : "Address"}</DisclosureTrigger>
          )}
        </form.Subscribe>
        <CollapsibleContent keepMounted className="flex flex-col gap-4">
          <form.Subscribe selector={(state) => shownSlug(state.values)}>
            {(shown) => (
              <form.Field name="slug">
                {(field) => (
                  <TextField
                    id="new-project-slug"
                    label="Address"
                    description="The last part of its address, filled in from the name."
                    value={shown}
                    onChange={(event) => field.handleChange(event.target.value)}
                    problem={problems.slug}
                    disabled={made !== undefined}
                    spellCheck={false}
                  />
                )}
              </form.Field>
            )}
          </form.Subscribe>
        </CollapsibleContent>
      </Collapsible>
    </DialogForm>
  );
}
