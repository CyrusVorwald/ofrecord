import { Button } from "@ofrecord/ui/components/button";
import { ItemContent } from "@ofrecord/ui/components/item";
import { NativeSelectOption } from "@ofrecord/ui/components/native-select";
import { Separator } from "@ofrecord/ui/components/separator";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { CommandButton } from "@/components/command-button";
import { NotHere } from "@/components/empty-states";
import { ErrorMessage, Pending } from "@/components/error-message";
import { Select, selectOptions } from "@/components/fields";
import { FormDialog } from "@/components/form-dialog";
import { ListGroup, ListRow } from "@/components/list-rows";
import { Section } from "@/components/section";
import { PageHeading } from "@/components/shell/page-header";
import { textLink } from "@/components/tab-link";
import { ApiError } from "@/lib/api";
import { firstView } from "@/lib/case-list";
import { useFocusOn } from "@/lib/focus";
import { keys } from "@/lib/keys";
import { managesDefinitions, managesProject, mayRun, useSession } from "@/lib/session";
import { grantList, memberList, type Project, projectList, roleList } from "@/lib/tables";
import { say } from "@/lib/toasts";
import { useUndoableWrite, useWrite } from "@/lib/writes";
import { Forms, Objects, Policies } from "./definitions";
import { GrantForm } from "./member-forms";
import { NameSetting } from "./name-setting";
import { Processes } from "./processes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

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
      key: `project:${project.id}`,
    }),
  });
  // Restored, it says so, in place of the archive's toast and its Undo (clarity critique).
  const restore = useWrite("restore-project", {
    invalidates,
    onSuccess: () => say(`Restored ${project.name}`, { key: `project:${project.id}` }),
  });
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
              write={restore}
              showError={false}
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
      {!archived && managesDefinitions(session, project.id) && (
        <>
          <Processes project={project} />
          <Objects project={project} />
          <Forms project={project} />
          <Policies project={project} />
        </>
      )}
      {!archived && <People project={project} />}
      {!archived && mayArchive && (
        <>
          <Separator />
          <div ref={refusal} className="flex flex-col items-start gap-2">
            <CommandButton
              id={ARCHIVE}
              variant="outline"
              touch
              className="max-md:w-full"
              write={archive}
              showError={false}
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
 * Who holds a role in the project (wave 7, SA-10), as Linear's team settings list its members: each
 * role with the members holding it here, a role granted across the organization left to Members;
 * Grant a role, for a reader who may grant here, chooses a member and opens the grant form fixed to
 * this project. Revoking stays on Members, where each grant is one row of its member's.
 */
function People({ project }: { project: Project }) {
  const session = useSession();
  const grantsRead = useQuery(grantList);
  const membersRead = useQuery(memberList);
  const rolesRead = useQuery(roleList);
  // Nothing is said of who holds a role until all three are read: "No one holds a role" while
  // they load contradicted Members (clarity critique, settings).
  const read = grantsRead.data && membersRead.data && rolesRead.data;
  const grants = grantsRead.data?.items ?? [];
  const members = (membersRead.data?.items ?? []).filter((m) => m.status !== "removed");
  const roles = rolesRead.data?.items ?? [];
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
      {!read ? (
        <Pending
          error={grantsRead.error ?? membersRead.error ?? rolesRead.error}
          what="people in this project"
          lines={2}
        />
      ) : byRole.length === 0 ? (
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
