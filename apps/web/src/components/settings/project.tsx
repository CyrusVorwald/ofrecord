import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { ItemActions, ItemContent } from "@ofrecord/ui/components/item";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Separator } from "@ofrecord/ui/components/separator";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { problemAt, Select, selectOptions, TextField } from "@/components/fields";
import { InlineConfirm } from "@/components/inline-confirm";
import { ListGroup, ListRow } from "@/components/list-rows";
import { ProcessReport } from "@/components/process/report";
import { Section } from "@/components/section";
import { PageHeading } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { ApiError, type Output } from "@/lib/api";
import { firstView } from "@/lib/case-list";
import { focusShown, useFocusOn } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { managesDefinitions, managesProject, mayRun, useSession } from "@/lib/session";
import { type Project, projectList, roleList, templateList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { Forms, Objects, Policies } from "./definitions";
import { Processes } from "./processes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Template = Output<"list-templates">["items"][number];

export const PROJECT_HEADING = "project-heading";
const NAME = "project-name";
const RENAME = "project-rename";
const RESTORE = "project-restore";
const ARCHIVE = "project-archive";
const invalidates = [keys.lists("projects")];

export function ProjectPage({ slug }: { slug: string }) {
  const session = useSession();
  const project = useSuspenseQuery({
    ...projectList,
    select: (page) => page.items.find((p) => p.slug === slug),
  }).data;
  return project && managesProject(session, project.id) ? (
    <ProjectSettings project={project} />
  ) : (
    <SettingsLayout section="Projects">
      <NotHere title="This project does not exist, or you cannot configure it" level={2} />
    </SettingsLayout>
  );
}

function ProjectSettings({ project }: { project: Project }) {
  const session = useSession();
  const archived = project.archived_at !== null;
  const mayRename = !archived && mayRun(session, "update-project", project.id);
  const mayArchive = mayRun(session, "archive-project", project.id);
  const [mode, setMode] = useState<"idle" | "renaming" | "archiving">("idle");
  const rename = useWrite("update-project", { invalidates });
  const archive = useWrite("archive-project", { invalidates });
  const restore = useWrite("restore-project", { invalidates });
  const focusOn = useFocusOn();
  const offline = useOfflineReason();
  const settle = (on: string) => {
    setMode("idle");
    focusOn(on);
  };

  const submitName = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name") ?? "");
    rename.mutate(
      { project_id: project.id, name },
      { onSuccess: () => settle(PROJECT_HEADING), onError: () => focusOn(NAME) },
    );
  };
  const cancelRename = () => {
    rename.reset();
    settle(RENAME);
  };
  const nameProblem = problemAt(rename.error, "name");
  const refusedOverCases =
    archive.error instanceof ApiError && archive.error.refusal?.code === "project-has-open-cases";

  return (
    <SettingsLayout section="Projects" page={project.name}>
      <div className="flex flex-wrap items-center gap-2">
        <PageHeading id={PROJECT_HEADING}>{project.name}</PageHeading>
        {mayRename && mode !== "renaming" && (
          <Button id={RENAME} variant="ghost" size="sm" onClick={() => setMode("renaming")} touch>
            Rename
          </Button>
        )}
      </div>
      {mode === "renaming" && (
        <form
          noValidate
          onSubmit={submitName}
          onKeyDown={(event) => event.key === "Escape" && cancelRename()}
          aria-label="Rename the project"
          className="flex flex-col gap-3 md:flex-row md:items-end"
        >
          <TextField
            id={NAME}
            name="name"
            label="Name"
            defaultValue={project.name}
            problem={nameProblem}
            aria-required
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
          />
          <div className="flex gap-2">
            <CommandButton
              type="submit"
              touch
              pending={rename.isPending}
              aria-describedby={offline}
            >
              Save
            </CommandButton>
            <Button variant="ghost" touch onClick={cancelRename}>
              Cancel
            </Button>
          </div>
          {rename.error && !nameProblem && <ErrorMessage error={rename.error} />}
        </form>
      )}
      {archived && (
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">Archived</p>
          {mayRun(session, "restore-project", project.id) && (
            <CommandButton
              id={RESTORE}
              pending={restore.isPending}
              aria-describedby={offline}
              onClick={() =>
                restore.mutate({ project_id: project.id }, { onSuccess: () => settle(ARCHIVE) })
              }
              touch
              className="max-md:w-full"
            >
              Restore project
            </CommandButton>
          )}
          {restore.error && <ErrorMessage error={restore.error} />}
        </div>
      )}
      {!archived && managesDefinitions(session, project.id) && (
        <>
          <Processes project={project} />
          <Objects project={project} />
          <Forms project={project} />
          <Policies project={project} />
        </>
      )}
      {!archived && mayRun(session, "enable-template", project.id) && (
        <Templates project={project} />
      )}
      {!archived && mayArchive && (
        <>
          <Separator />
          {mode === "archiving" ? (
            <InlineConfirm
              text={operations["archive-project"].confirmation}
              action="Archive project"
              pending={archive.isPending}
              describedBy={offline}
              error={archive.error}
              errorAction={
                refusedOverCases && (
                  <Link
                    to="/projects/$projectSlug/cases"
                    params={{ projectSlug: project.slug }}
                    search={firstView}
                    className={textLink}
                  >
                    Active cases
                  </Link>
                )
              }
              onConfirm={() =>
                archive.mutate({ project_id: project.id }, { onSuccess: () => settle(RESTORE) })
              }
              onCancel={() => {
                archive.reset();
                settle(ARCHIVE);
              }}
            />
          ) : (
            <Button
              id={ARCHIVE}
              variant="outline"
              onClick={() => setMode("archiving")}
              touch
              className="self-start max-md:w-full"
            >
              Archive project
            </Button>
          )}
        </>
      )}
    </SettingsLayout>
  );
}

/** The templates the project may enable, for a reader who may enable one in it. */
function Templates({ project }: { project: Project }) {
  const templates = useSuspenseQuery(templateList(project.id)).data.items;
  return (
    <Section title="Templates">
      <ListGroup name="Templates" layout="plain">
        {templates.map((t) => (
          <TemplateRow key={t.slug} template={t} project={project} />
        ))}
      </ListGroup>
    </Section>
  );
}

/**
 * A template: its name and the server's description, who reviews, and, where its reviews or
 * approvals are kept from their submitter, whom to ask if that leaves no one (wave 5; a role named
 * here, never a silent default), then "Enabled" with the way to its cases, or Enable, described by the registry's confirmation, which names what it installs and that it
 * cannot be undone. The verification report of the version it saved follows, with focus on its
 * heading; a refusal over blocking findings shows its report under the server's message.
 */
function TemplateRow({ template: t, project }: { template: Template; project: Project }) {
  const id = useId();
  const [fallback, setFallback] = useState("");
  // The template's own roles, then the organization's others, once they have loaded.
  const known = useQuery(roleList).data?.items.map((r) => r.name) ?? [];
  const roles = [...new Set([...t.installs.roles, ...known])];
  const offline = useOfflineReason();
  const enable = useWrite("enable-template", {
    invalidates: [
      templateList(project.id).queryKey,
      keys.lists("processes", { project_id: project.id }),
      // The object a template adds, which New process needs.
      keys.lists("objects"),
      // The roles a template adds, which the members page offers.
      keys.lists("roles"),
      // The forms and policies a template adds, which the settings list.
      keys.lists("forms"),
      keys.lists("policies"),
    ],
  });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (enable.data) focusShown(heading.current);
  }, [enable.data]);
  const report =
    enable.data?.process_version.verification_report ??
    (enable.error instanceof ApiError ? enable.error.report : undefined);
  return (
    <ListRow layout="plain" render={<li />} className="items-start max-md:flex-col">
      <ItemContent className="min-w-0 gap-2">
        <h3 className="font-medium">{t.name}</h3>
        <p className="text-muted-foreground">{t.description}</p>
        {t.who_reviews && (
          <p>
            <span className="font-medium">Who reviews?</span> {t.who_reviews}
          </p>
        )}
        {t.asks_fallback && !t.enabled_process_id && (
          <div className="max-w-xs">
            <Select
              id={`${id}-fallback`}
              label="If no one else may decide"
              value={fallback}
              onChange={setFallback}
              aria-describedby={`${id}-fallback-about`}
            >
              <NativeSelectOption value="">Wait for someone</NativeSelectOption>
              {selectOptions(roles.map((r) => [r, r]))}
            </Select>
            <p id={`${id}-fallback-about`} className="mt-1 text-muted-foreground">
              Asked when separation of duties leaves no one else to review or approve, as when the
              person who started a case is its only reviewer.
            </p>
          </div>
        )}
        {!t.enabled_process_id && (
          <p id={`${id}-confirmation`} className="text-muted-foreground">
            {operations["enable-template"].confirmation.replace("{template}", t.name)}
          </p>
        )}
        {enable.error && <ErrorMessage error={enable.error} />}
        {report && <ProcessReport report={report} heading={heading} />}
      </ItemContent>
      {t.enabled_process_id ? (
        <ItemActions className="gap-3 md:flex-col md:items-end md:gap-1">
          <span>Enabled</span>
          <Link
            to="/projects/$projectSlug/cases"
            params={{ projectSlug: project.slug }}
            search={{ process_id: t.enabled_process_id }}
            className={textLink}
          >
            See cases
          </Link>
        </ItemActions>
      ) : (
        <CommandButton
          pending={enable.isPending}
          aria-describedby={offline ? `${id}-confirmation ${offline}` : `${id}-confirmation`}
          onClick={() =>
            enable.mutate({
              project_id: project.id,
              template: t.slug,
              ...(fallback ? { fallback_role: fallback } : {}),
            })
          }
          touch
          className="max-md:w-full"
        >
          Enable
        </CommandButton>
      )}
    </ListRow>
  );
}
