import { z } from "zod";
import { actorKinds } from "../actors.ts";
import { queryBoolean, rowId, slug } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

/** A project's name, as create and rename take it. */
const projectName = z
  .string()
  .trim()
  .min(1, "Enter a name.")
  .max(200, "A name is at most 200 characters.");

/** A Member's standing: invited until first sign-in, active, or removed. */
export const memberStatuses = ["invited", "active", "removed"] as const;

/** Organization group (docs/api-surface.md, Organization). Row shapes are table rows in wire casing. */
export const MemberRow = z
  .object({
    id: z.string(),
    actor_id: z.string(),
    email: z.string(),
    display_name: z.string(),
    status: z.enum(memberStatuses),
    created_at: z.string(),
  })
  .meta({ id: "MemberRow" });

export const RoleRow = z
  .object({
    id: z.string(),
    name: z.string(),
    permissions: z.array(z.string()),
    is_builtin: z.boolean(),
    created_at: z.string(),
  })
  .meta({ id: "RoleRow" });

export const ProjectRow = z
  .object({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    archived_at: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .meta({ id: "ProjectRow" });

/** A Role granted to a Member, Organization-wide when `project_id` is null; revoked once. */
export const RoleGrantRow = z
  .object({
    id: z.string(),
    member_id: z.string(),
    role_id: z.string(),
    project_id: z.string().nullable(),
    created_at: z.string(),
    revoked_at: z.string().nullable(),
  })
  .meta({ id: "RoleGrantRow" });

/** One grant a write asks for: a Role, in one Project or, with null, across the Organization. */
const GrantInput = z.object({ role_id: z.uuid("Choose a role."), project_id: rowId.nullable() });

/** An Actor as the directory names it; ids elsewhere stay bare and a client joins them here. */
export const ActorRow = z
  .object({
    id: z.string(),
    kind: z.enum(actorKinds),
    display_name: z.string(),
    disabled_at: z.string().nullable(),
  })
  .meta({ id: "ActorRow" });

export const WhoamiOutput = z
  .object({
    actor: z.object({ id: z.string(), kind: z.enum(actorKinds), display_name: z.string() }),
    organization: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
    member: z.object({ id: z.string(), email: z.string() }).nullable(),
    channel: z.string(),
    permissions: z.object({
      organization: z.array(z.string()),
      projects: z.record(z.string(), z.array(z.string())),
    }),
  })
  .meta({ id: "WhoamiOutput" });

export const whoami = contract({
  name: "whoami",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/whoami",
  input: z.object({}),
  output: WhoamiOutput,
  permissions: [],
  phase: 1,
  description: "Who is signed in, in which organization, and what they may do.",
});

export const listMembers = contract({
  name: "list-members",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/members",
  input: z.object(pageInput),
  output: page(MemberRow),
  permissions: [],
  phase: 1,
  description: "The members of the organization.",
});

export const listActors = contract({
  name: "list-actors",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/actors",
  input: z.object({ ids: z.array(rowId).max(200).optional(), ...pageInput }),
  output: page(ActorRow),
  permissions: [],
  phase: 1,
  description:
    "The actors of the organization by name, the system included, or those with the ids given.",
});

export const listRoles = contract({
  name: "list-roles",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/roles",
  input: z.object(pageInput),
  output: page(RoleRow),
  permissions: [],
  phase: 1,
  description: "The roles of the organization and the permissions each grants.",
});

export const listProjects = contract({
  name: "list-projects",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects",
  input: z.object({ include_archived: queryBoolean, ...pageInput }),
  output: page(ProjectRow),
  permissions: [],
  phase: 1,
  description: "The projects the caller can see; archived ones only with include_archived.",
});

export const getProject = contract({
  name: "get-project",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}",
  input: z.object({ project_id: rowId }),
  output: ProjectRow,
  permissions: ["project.read"],
  phase: 1,
  description: "One project.",
});

export const createProject = contract({
  name: "create-project",
  group: "organization",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects",
  input: z.object({
    name: projectName,
    slug: slug.max(100, "A slug is at most 100 characters.").optional(),
  }),
  output: ProjectRow,
  status: 201,
  permissions: ["org.manage"],
  confirmation: "Create the project {name}.",
  phase: 1,
  description:
    "Creates a project; its slug comes from its name unless given. A taken slug answers 409.",
});

export const updateProject = contract({
  name: "update-project",
  group: "organization",
  kind: "write",
  tier: 2,
  method: "PATCH",
  path: "/projects/{project_id}",
  input: z.object({ project_id: rowId, name: projectName }),
  output: ProjectRow,
  permissions: ["project.manage"],
  confirmation: "Change the project.",
  phase: 1,
  description: "Renames a project.",
});

export const archiveProject = contract({
  name: "archive-project",
  group: "organization",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/archive",
  input: z.object({ project_id: rowId }),
  output: ProjectRow,
  permissions: ["project.manage"],
  confirmation: "Archive the project. Its cases stay readable and no case starts in it.",
  errors: ["project-has-open-cases"],
  destructive: true,
  phase: 1,
  description:
    "Archives a project: its cases are read and never changed, and no case starts in it. Refused while a case of the project is open.",
});

export const restoreProject = contract({
  name: "restore-project",
  group: "organization",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/projects/{project_id}/restore",
  input: z.object({ project_id: rowId }),
  output: ProjectRow,
  permissions: ["project.manage"],
  confirmation: "Bring the project back.",
  phase: 1,
  description: "Brings an archived project back.",
});

/** A project administrator may run this too; the service checks it, since the projects come from the body. */
export const inviteMember = contract({
  name: "invite-member",
  group: "organization",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/members",
  input: z.object({
    email: z.email("Enter an email address.").max(320),
    display_name: z.string().trim().min(1, "Enter a name.").max(200),
    grants: z.array(GrantInput).min(1).max(50),
  }),
  output: MemberRow,
  status: 201,
  permissions: ["project.manage"],
  confirmation: "Invite {email}.",
  phase: 1,
  description:
    "Invites a person by email with the roles given; they become active on their first sign-in. A removed member's email brings that member back under the name they had, and one still invited is invited again. An active member's email answers 409.",
});

export const removeMember = contract({
  name: "remove-member",
  group: "organization",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/members/{member_id}/remove",
  input: z.object({ member_id: rowId }),
  output: MemberRow,
  permissions: ["org.members.manage"],
  confirmation: "Remove this member. Their roles are revoked and they can no longer sign in.",
  errors: ["last-administrator"],
  destructive: true,
  phase: 1,
  description:
    "Removes a member and revokes their roles; their history stays theirs. Refused when it would leave no active member who can manage members.",
});

export const listRoleGrants = contract({
  name: "list-role-grants",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/role-grants",
  input: z.object({ member_id: rowId.optional(), project_id: rowId.optional(), ...pageInput }),
  output: page(RoleGrantRow),
  permissions: [],
  phase: 1,
  description:
    "The role grants in force, of one member or in one project (organization-wide grants included) when named.",
});

export const grantRole = contract({
  name: "grant-role",
  group: "organization",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/role-grants",
  input: z.object({ member_id: rowId, ...GrantInput.shape }),
  output: RoleGrantRow,
  permissions: ["project.manage"],
  confirmation: "Grant this role.",
  phase: 1,
  description:
    "Grants a role to a member, in one project or across the organization; an identical grant in force is answered as it is. A role with an organization permission is granted across the organization only.",
});

export const revokeRole = contract({
  name: "revoke-role",
  group: "organization",
  kind: "write",
  tier: 2,
  method: "POST",
  path: "/role-grants/{role_grant_id}/revoke",
  input: z.object({ role_grant_id: rowId }),
  output: RoleGrantRow,
  permissions: ["project.manage"],
  confirmation: "Revoke this role.",
  errors: ["last-administrator"],
  destructive: true,
  phase: 1,
  description:
    "Revokes a role grant; who the open cases ask changes at once. Refused when it would leave no active member who can manage members.",
});

export const organizationContracts = [
  whoami,
  listMembers,
  listActors,
  listRoles,
  listProjects,
  getProject,
  createProject,
  updateProject,
  archiveProject,
  restoreProject,
  inviteMember,
  removeMember,
  listRoleGrants,
  grantRole,
  revokeRole,
];
