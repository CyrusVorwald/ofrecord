import { organizationOnly, permissionText, roleSummary } from "@ofrecord/schemas/permission-text";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { ListGroup, ListRow } from "@/components/list-rows";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import { grantList, memberList, projectList, roleList } from "@/lib/tables";
import { SettingsLayout } from "./settings-layout";

type Role = Output<"list-roles">["items"][number];

/** Who holds a role, each where: "Rowan Reviewer in Purchasing", "Avery Admin across the organization". */
export function holdersOf(
  role: Role,
  grants: Output<"list-role-grants">["items"],
  names: Map<string, string>,
  projects: Map<string, string>,
): string[] {
  return grants
    .filter((g) => g.role_id === role.id)
    .flatMap((g) => {
      const who = names.get(g.member_id);
      if (!who) return [];
      if (g.project_id === null) return [`${who} across the organization`];
      const where = projects.get(g.project_id);
      return where ? [`${who} in ${where}`] : [];
    })
    .sort((a, b) => a.localeCompare(b));
}

/**
 * The organization's roles, read only (wave 7, SA-4), as GitHub describes each role where it is
 * chosen: each by name with one line of what it allows, "Across the organization only" for a role
 * with an organization permission, and, opened with Enter or a press, every permission in a plain
 * sentence and who holds the role where. Editing roles is a later change.
 */
export function RolesPage() {
  const roles = [...useSuspenseQuery(roleList).data.items].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const grants = useSuspenseQuery(grantList).data.items;
  const members = useSuspenseQuery(memberList).data.items;
  const projects = useSuspenseQuery(projectList).data.items;
  const names = new Map(members.map((m) => [m.id, m.display_name]));
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  const [open, setOpen] = useState<string>();
  const toggle = (id: string) => setOpen((was) => (was === id ? undefined : id));
  const { itemProps } = useListNavigation(
    roles.map((r) => r.id),
    toggle,
    false,
    { primary: true },
  );
  return (
    <SettingsLayout section="Roles">
      <p className="text-sm text-muted-foreground">
        What each role lets its holders do. Grant a role from Members.
      </p>
      <ListGroup name="Roles" layout="plain">
        {roles.map((role) => {
          const shown = open === role.id;
          const holders = holdersOf(role, grants, names, projectNames);
          return (
            <li key={role.id} className="flex flex-col">
              <ListRow
                layout="plain"
                {...itemProps(role.id)}
                role="button"
                aria-expanded={shown}
                aria-controls={`role-${role.id}`}
                onClick={() => toggle(role.id)}
                className="cursor-default flex-col items-start gap-0.5"
              >
                <span className="flex w-full items-center gap-2">
                  <ChevronRightIcon
                    aria-hidden
                    className={`size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${shown ? "rotate-90" : ""}`}
                  />
                  <span className="font-medium">{role.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                    {holders.length === 1 ? "1 holder" : `${holders.length} holders`}
                  </span>
                </span>
                <span className="pl-6 text-sm text-pretty text-muted-foreground">
                  {roleSummary(role.permissions)}
                  {organizationOnly(role.permissions) && " Granted across the organization only."}
                </span>
              </ListRow>
              {shown && (
                <div id={`role-${role.id}`} className="flex flex-col gap-3 pb-3 pl-9 text-sm">
                  <ul aria-label={`What ${role.name} allows`} className="list-disc pl-4">
                    {role.permissions.map((p) => (
                      <li key={p}>{permissionText[p as keyof typeof permissionText] ?? p}</li>
                    ))}
                  </ul>
                  <p className="text-muted-foreground">
                    {holders.length ? `Held by ${holders.join(", ")}.` : "No one holds it yet."}
                  </p>
                </div>
              )}
            </li>
          );
        })}
      </ListGroup>
    </SettingsLayout>
  );
}
