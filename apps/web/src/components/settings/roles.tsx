import { organizationOnly, permissionText, roleSummary } from "@ofrecord/schemas/permission-text";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ofrecord/ui/components/collapsible";
import { useSuspenseQuery } from "@tanstack/react-query";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { ErrorMessage } from "@/components/error-message";
import { Check } from "@/components/fields";
import { ListGroup, ListRow, rowStandard } from "@/components/list-rows";
import { useListNavigation } from "@/hooks/use-list-navigation";
import type { Output } from "@/lib/api";
import { counted } from "@/lib/format";
import { keys } from "@/lib/keys";
import { byName, sortedByName } from "@/lib/order";
import { mayRun, useSession } from "@/lib/session";
import { grantList, memberList, projectList, roleList } from "@/lib/tables";
import { useWrite } from "@/lib/writes";
import { SettingsLayout, useOfflineReason } from "./settings-layout";

type Role = Output<"list-roles">["items"][number];

/** Who holds a role, each where: "Rowan Reviewer in Purchasing", "Avery Admin across the organization". */
function holdersOf(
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
    .sort(byName);
}

/**
 * The organization's roles, read only (wave 7, SA-4), as GitHub describes each role where it is
 * chosen: each by name with one line of what it allows, "Across the organization only" for a role
 * with an organization permission, and, opened with Enter or a press, every permission in a plain
 * sentence and who holds the role where. An administrator switches one permission on a role
 * there, Export lists as CSV (owner, 27 October); editing roles otherwise is a later change.
 */
export function RolesPage() {
  const roles = sortedByName(useSuspenseQuery(roleList).data.items);
  const grants = useSuspenseQuery(grantList).data.items;
  const members = useSuspenseQuery(memberList).data.items;
  const projects = useSuspenseQuery(projectList).data.items;
  const names = new Map(members.map((m) => [m.id, m.display_name]));
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  const manages = mayRun(useSession(), "update-role");
  const [open, setOpen] = useState<string>();
  const toggle = (id: string) => setOpen((was) => (was === id ? undefined : id));
  // Enter on a row is its disclosure's own, as a press is (`CollapsibleTrigger`).
  const { itemProps } = useListNavigation(
    roles.map((r) => r.id),
    undefined,
    false,
    { primary: true },
  );
  return (
    <SettingsLayout section="Roles">
      <ListGroup name="Roles" layout="plain">
        {roles.map((role) => {
          const shown = open === role.id;
          const holders = holdersOf(role, grants, names, projectNames);
          return (
            <Collapsible
              key={role.id}
              open={shown}
              onOpenChange={() => toggle(role.id)}
              render={<li className="flex flex-col" />}
            >
              <CollapsibleTrigger
                nativeButton={false}
                render={
                  <ListRow
                    layout="plain"
                    {...itemProps(role.id)}
                    className={`cursor-default flex-col items-start ${rowStandard.two}`}
                  />
                }
              >
                <span className="flex w-full items-center gap-2">
                  <ChevronRightIcon
                    aria-hidden
                    className={`size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none ${shown ? "rotate-90" : ""}`}
                  />
                  <span data-row-title className={rowStandard.title}>
                    {role.name}
                  </span>
                  <span className={`ml-auto tabular-nums ${rowStandard.meta}`}>
                    {counted(holders.length, "holder")}
                  </span>
                </span>
                <span className={`pl-6 text-pretty ${rowStandard.meta}`}>
                  {roleSummary(role.permissions)}
                  {organizationOnly(role.permissions) && " Granted across the organization only."}
                </span>
              </CollapsibleTrigger>
              <CollapsibleContent className="flex flex-col gap-3 pb-3 pl-9 text-sm">
                <ul aria-label={`What ${role.name} allows`} className="list-disc pl-4">
                  {/* Export is said once: by its box, to whoever switches it. */}
                  {role.permissions
                    .filter((p) => !(manages && p === "project.export"))
                    .map((p) => (
                      <li key={p}>{permissionText[p as keyof typeof permissionText] ?? p}</li>
                    ))}
                </ul>
                {manages && <ExportSwitch role={role} />}
                <p className="text-muted-foreground">
                  {holders.length ? `Held by ${holders.join(", ")}.` : "No one holds it yet."}
                </p>
              </CollapsibleContent>
            </Collapsible>
          );
        })}
      </ListGroup>
    </SettingsLayout>
  );
}

/**
 * Whether a role's holders may export lists as CSV (owner, 27 October), as Linear, Attio, and
 * HubSpot let an administrator keep export from a role. It changes who may act, so while it is
 * sent the box shows the change being saved, from the write's own input, greyed, with "Saving…",
 * and takes no other press; then the box as the server answers it, or refused, the stored choice
 * with why (D-2, interaction standard FB-2). Admin holds every permission, so its box is held on.
 */
function ExportSwitch({ role }: { role: Role }) {
  const save = useWrite("update-role", { invalidates: [keys.lists("roles"), keys.session()] });
  const offline = useOfflineReason();
  const admin = role.is_builtin && role.name === "Admin";
  const id = `role-${role.id}-export`;
  // While saved, the change from the write's own input (D-2).
  const saving = save.isPending ? save.variables?.input.permissions?.["project.export"] : undefined;
  return (
    <div className="flex flex-col gap-1">
      <Check
        id={id}
        label="Export lists as CSV"
        checked={saving ?? role.permissions.includes("project.export")}
        disabled={admin || save.isPending || !!offline}
        description={
          save.isPending
            ? "Saving…"
            : admin
              ? "Admin holds every permission."
              : (offline ??
                "Lists of cases and records, their insights, and audit packages of several cases. An audit package of one case is allowed by Generates audit packages.")
        }
        onChange={(on) => save.mutate({ role_id: role.id, permissions: { "project.export": on } })}
      />
      {save.error ? <ErrorMessage error={save.error} /> : null}
    </div>
  );
}
