import { z } from "zod";
import { actorKinds } from "../actors.ts";
import { rowId } from "../inputs.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";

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
  input: z.object(pageInput),
  output: page(ProjectRow),
  permissions: [],
  phase: 1,
  description: "The projects the caller can see.",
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

export const organizationContracts = [
  whoami,
  listMembers,
  listActors,
  listRoles,
  listProjects,
  getProject,
];
