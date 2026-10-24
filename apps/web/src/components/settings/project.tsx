import { operations } from "@ofrecord/schemas/operations";
import { Button } from "@ofrecord/ui/components/button";
import { ItemActions, ItemContent } from "@ofrecord/ui/components/item";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Separator } from "@ofrecord/ui/components/separator";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage } from "@/components/error-message";
import { Select, selectOptions } from "@/components/fields";
import { FormDialog } from "@/components/form-dialog";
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
import {
  grantList,
  memberList,
  type Project,
  processList,
  projectList,
  roleList,
  templateList,
} from "@/lib/tables";
import { useUndoableWrite, useWrite } from "@/lib/writes";
import { Forms, Objects, Policies } from "./definitions";
import { GrantForm } from "./member-forms";
import { NameSetting } from "./name-setting";
import { Processes } from "./processes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Template = Output<"list-templates">["items"][number];

export const PROJECT_HEADING = "project-heading";
const NAME = "project-name";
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
  const rename = useUndoableWrite("update-project", {
    invalidates,
    undo: (input) => ({
      title: `Project renamed to ${input.name}`,
      revert: (send) => send("update-project", { project_id: project.id, name: project.name }),
    }),
  });
  // Reversible, so done at once, with Undo in its toast (interaction standard FB-4).
  const archive = useUndoableWrite("archive-project", {
    invalidates,
    undo: () => ({
      title: `Archived ${project.name}`,
      revert: (send) => send("restore-project", { project_id: project.id }),
    }),
  });
  const restore = useWrite("restore-project", { invalidates });
  const focusOn = useFocusOn();
  const offline = useOfflineReason();
  const refusedOverCases =
    archive.error instanceof ApiError && archive.error.refusal?.code === "project-has-open-cases";
  // A refusal at the page's end is brought into view, focus staying on Archive project.
  const refusal = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (archive.error) refusal.current?.scrollIntoView({ block: "nearest" });
  }, [archive.error]);

  return (
    <SettingsLayout section="Projects" page={project.name}>
      <PageHeading id={PROJECT_HEADING}>{project.name}</PageHeading>
      {mayRename && (
        <NameSetting
          id={NAME}
          name={project.name}
          what="The project's name, as its pages and cases show it."
          manages
          write={rename}
          send={(name) => rename.mutate({ project_id: project.id, name })}
        />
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
                restore.mutate({ project_id: project.id }, { onSuccess: () => focusOn(ARCHIVE) })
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
      {/* With no process yet, enabling a template is the next step, so it comes first (SA-10). */}
      {!archived && <TemplatesAt project={project} first />}
      {!archived && managesDefinitions(session, project.id) && (
        <>
          <Processes project={project} />
          <Objects project={project} />
          <Forms project={project} />
          <Policies project={project} />
        </>
      )}
      {!archived && <People project={project} />}
      {!archived && <TemplatesAt project={project} first={false} />}
      {!archived && mayArchive && (
        <>
          <Separator />
          <div ref={refusal} className="flex flex-col items-start gap-2">
            <CommandButton
              id={ARCHIVE}
              variant="outline"
              touch
              className="max-md:w-full"
              pending={archive.isPending}
              aria-describedby={offline}
              onClick={() =>
                archive.mutate(
                  { project_id: project.id },
                  // Archived, the page shows Restore where Archive was.
                  { onSuccess: () => focusOn(RESTORE) },
                )
              }
            >
              Archive project
            </CommandButton>
            {archive.error && (
              <ErrorMessage error={archive.error}>
                {refusedOverCases && (
                  <Link
                    to="/projects/$projectSlug/cases"
                    params={{ projectSlug: project.slug }}
                    search={firstView}
                    className={textLink}
                  >
                    Active cases
                  </Link>
                )}
              </ErrorMessage>
            )}
          </div>
        </>
      )}
    </SettingsLayout>
  );
}

/**
 * The templates, for a reader who may enable one in the project: first while it has no process, as
 * enabling one is then the next step (SA-10), after its definitions otherwise.
 */
function TemplatesAt({ project, first }: { project: Project; first: boolean }) {
  const may = mayRun(useSession(), "enable-template", project.id);
  const none = useSuspenseQuery(processList(project.id)).data.items.length === 0;
  // Where the page opened them, they stay: enabling one makes a process, and moving the block
  // then would drop its report and the focus on it.
  const [atFirst] = useState(none);
  return may && atFirst === first ? <Templates project={project} /> : null;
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

/**
 * Who holds a role in the project (wave 7, SA-10), as Linear's team settings list its members: each
 * role with the members holding it here, a role granted across the organization left to Members;
 * Grant a role, for a reader who may grant here, chooses a member and opens the grant form fixed to
 * this project. Revoking stays on Members, where each grant is one row of its member's.
 */
function People({ project }: { project: Project }) {
  const session = useSession();
  const grants = useQuery(grantList).data?.items ?? [];
  const members = (useQuery(memberList).data?.items ?? []).filter((m) => m.status !== "removed");
  const roles = useQuery(roleList).data?.items ?? [];
  const [choosing, setChoosing] = useState(false);
  const [memberId, setMemberId] = useState("");
  const id = useId();
  const mayGrantHere = mayRun(session, "grant-role", project.id);
  const here = grants.filter((g) => g.project_id === project.id && g.revoked_at === null);
  const byRole = roles
    .map((role) => ({
      role,
      holders: members.filter((m) =>
        here.some((g) => g.role_id === role.id && g.member_id === m.id),
      ),
    }))
    .filter((r) => r.holders.length > 0);
  const people = new Set(here.map((g) => g.member_id)).size;
  const chosen = members.find((m) => m.id === memberId);
  const close = () => {
    setChoosing(false);
    setMemberId("");
  };
  return (
    <Section
      title={`People${people ? ` (${people})` : ""}`}
      actions={
        mayGrantHere && (
          // A layer over the list (review S8): the member first, then the grant fixed to here.
          <FormDialog
            open={choosing}
            onOpenChange={(open) => (open ? setChoosing(true) : close())}
            title={`Grant a role in ${project.name}`}
            trigger={
              <Button variant="ghost" size="sm" touch>
                <PlusIcon aria-hidden />
                Grant a role
              </Button>
            }
          >
            <div className="flex flex-col gap-4">
              <Select id={`${id}-member`} label="Member" value={memberId} onChange={setMemberId}>
                <NativeSelectOption value="">Choose a member</NativeSelectOption>
                {selectOptions(members.map((m) => [m.id, `${m.display_name} (${m.email})`]))}
              </Select>
              {chosen ? (
                <GrantForm
                  key={chosen.id}
                  member={chosen}
                  project={project}
                  roles={roles}
                  projects={[project]}
                  onDone={close}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Choose a member to grant a role to here.
                </p>
              )}
            </div>
          </FormDialog>
        )
      }
    >
      {byRole.length === 0 ? (
        <p className="text-muted-foreground">
          No one holds a role in {project.name} itself. Roles granted across the organization apply
          here too.
        </p>
      ) : (
        <ListGroup name={`People in ${project.name}`} layout="plain">
          {byRole.map(({ role, holders }) => (
            <ListRow
              key={role.id}
              layout="plain"
              render={<li />}
              className="items-start max-md:flex-col"
            >
              <ItemContent className="min-w-0 gap-0.5">
                <span className="font-medium">{role.name}</span>
                <span className="text-muted-foreground">
                  {holders.map((m) => m.display_name).join(", ")}
                </span>
              </ItemContent>
            </ListRow>
          ))}
        </ListGroup>
      )}
      <Link to="/settings/members" className={`${textLink} self-start`}>
        Manage people in Members
      </Link>
    </Section>
  );
}
