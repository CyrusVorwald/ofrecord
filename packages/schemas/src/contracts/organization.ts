import { z } from "zod";
import { actorKinds } from "../actors.ts";
import { since } from "../api-versions.ts";
import { ActorRef } from "../envelope.ts";
import {
  emailAddress,
  idOf,
  isoDate,
  isTimeZone,
  named,
  queryBoolean,
  recordedReason,
  rowId,
  searchQuery,
  slug,
} from "../inputs.ts";
import {
  checksCeilings,
  emailAddressStates,
  holidaySets,
  homeViews,
  themes,
  timeFormats,
} from "../lists.ts";
import {
  CaptureRule,
  meetingAcknowledgements,
  meetingAiSettings,
  meetingCaptureSettings,
} from "../meetings.ts";
import { page, pageInput } from "../pagination.ts";
import { contract } from "../registry.ts";
import { ParticipantListRow, ParticipantRow } from "./data.ts";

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
    /**
     * Whether mail to their address is failing (wave 5): `bounced`, `blocked`, or `complained`, the
     * last failure the provider reported, until a notice is sent to it again; null when none stands.
     */
    email_state: z.enum(emailAddressStates).nullable(),
    /**
     * When they joined (wave 7, SA-2): their first sign-in, else when an active member was made;
     * null while invited.
     */
    joined_at: since(z.string().nullable(), "2026-10-21"),
    /**
     * When they were last seen signed in: the newest of their sessions' activity and their last
     * sign-in; null before their first, and to a caller who does not hold `org.members.manage`
     * across the organization.
     */
    last_seen_at: since(z.string().nullable(), "2026-10-21"),
    /**
     * While a delegation of theirs is in force, when the last of those ends: they are away and
     * someone decides for them (wave 7, SA-6); null otherwise, and where the caller reads none.
     */
    away_until: since(z.string().nullable(), "2026-10-21"),
    /**
     * The time zone that last delegation's days were named in, so its day is said in it wherever
     * it is read (final review I7); null when it named none or they are not away.
     */
    away_time_zone: since(z.string().nullable(), "2026-10-21"),
    /** When they were last invited: an invitation sent again or a removed member invited again; null for one never invited. */
    invited_at: since(z.string().nullable(), "2026-10-21"),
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

/**
 * One project with its single audit watch (docs/public-records-plan.md), null when off: the Audit
 * year Process the System keeps from the FAC, and whether it starts each subrecipient's next one.
 */
export const ProjectDetail = ProjectRow.extend({
  audit_watch: z.object({ process_id: z.string(), starts_cases: z.boolean() }).nullable(),
}).meta({ id: "ProjectDetail" });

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

/**
 * A grant as a write that gives one answers it (wave 7, admin walkthrough review B1): `added` says
 * whether this write made it, false when the member already held that role there, so an Undo never
 * takes back a grant the write did not create.
 */
export const RoleGrantWritten = RoleGrantRow.extend({
  added: since(z.boolean(), "2026-10-21"),
}).meta({ id: "RoleGrantWritten" });

/** One grant a write asks for: a Role, in one Project or, with null, across the Organization. */
const GrantInput = z.strictObject({
  role_id: idOf("Choose a role."),
  project_id: idOf("Choose a project, or the whole organization.").nullable(),
});

/** An Actor as the directory names it; ids elsewhere stay bare and a client joins them here. */
export const ActorRow = z
  .object({
    id: z.string(),
    kind: z.enum(actorKinds),
    display_name: z.string(),
    disabled_at: z.string().nullable(),
  })
  .meta({ id: "ActorRow" });

/**
 * A home view as chosen (wave 7, OWN-1): the Inbox, My work, a Project's cases (`id` its Project),
 * or a saved case View (`id` the View); `id` null for the first two.
 */
export const HomeView = z
  .object({ kind: z.enum(homeViews), id: z.string().nullable() })
  .meta({ id: "HomeView" });
export type HomeView = z.infer<typeof HomeView>;

/** A home view to set: a Project's cases and a View name theirs, the Inbox and My work nothing. */
export const HomeViewInput = z
  .strictObject({ kind: z.enum(homeViews), id: rowId.nullable().default(null) })
  .refine((v) => (v.kind === "project" || v.kind === "view") === (v.id !== null), {
    error: "Choose a project or a view for this home view.",
    path: ["id"],
  })
  .meta({ id: "HomeViewInput" });

/**
 * Where the caller lands now: their own choice, else the Organization's default, else the Inbox;
 * a choice whose Project is archived or out of their reach, or whose View is gone or not theirs to
 * read, gives way to the next. A Project's cases name its slug, a View its Project's slug too.
 */
const ResolvedHome = z
  .object({
    kind: z.enum(homeViews),
    project_slug: z.string().nullable(),
    view_id: z.string().nullable(),
    /** Whose choice it is. */
    from: z.enum(["member", "organization", "default"]),
  })
  .meta({ id: "ResolvedHome" });

const WhoamiOutput = z
  .object({
    actor: ActorRef,
    organization: z.object({
      id: z.string(),
      name: z.string(),
      /** The short name outside people's emails come from; null when not set (wave 7, outside O1). */
      short_name: since(z.string().nullable(), "2026-10-21"),
      slug: z.string(),
      /**
       * The IANA time zone of the Organization's working calendar, which deadline days are counted
       * and named in (wave 7, CMP-3); set when the organization was made, so never null since
       * the owner's decision of 22 October, kept nullable as released.
       */
      time_zone: since(z.string().nullable(), "2026-10-21"),
    }),
    member: z
      .object({
        id: z.string(),
        email: z.string(),
        /** The IANA time zone their browser reported, or they chose; null until one has. */
        time_zone: z.string().nullable(),
        /** Whether they chose it on Profile, so times show in it, not the device's (wave 7, S6). */
        time_zone_chosen: since(z.boolean(), "2026-10-21"),
        /** Their own home view as chosen; null, the Organization's default (wave 7). */
        home_view: since(HomeView.nullable(), "2026-10-21"),
        /**
         * Whether the page's single-character keys act for them; off, only keys held with Ctrl,
         * Cmd, or Alt do (WCAG 2.1.4; wave 7).
         */
        single_key_shortcuts: since(z.boolean(), "2026-10-21"),
        /** How they read times: "24h", 14:05, or "12h", 2:05 pm (wave 7, daily walkthrough D-14). */
        time_format: since(z.enum(timeFormats), "2026-10-21"),
        /** Their theme: their system's light or dark, or always one (owner, 24 October). */
        theme: since(z.enum(themes), "2026-10-21"),
      })
      .nullable(),
    /** Where they land on opening OfRecord (wave 7, OWN-1). */
    home: since(ResolvedHome, "2026-10-21"),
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
  input: z.strictObject({}),
  output: WhoamiOutput,
  permissions: [],
  description: "Who is signed in, in which organization, and what they may do.",
});

export const updateMyPreferences = contract({
  name: "update-my-preferences",
  group: "organization",
  kind: "write",
  tier: 1,
  since: "2026-10-21",
  idempotent: true,
  method: "PATCH",
  path: "/me/preferences",
  input: z.strictObject({
    /** Where the caller lands on opening OfRecord; null, the Organization's default. */
    home_view: HomeViewInput.nullable().optional(),
    /** Whether the page's single-character keys act for the caller (wave 7, KB-7). */
    single_key_shortcuts: since(z.boolean().optional(), "2026-10-21"),
    /** How the caller reads times (wave 7, daily walkthrough D-14). */
    time_format: since(z.enum(timeFormats).optional(), "2026-10-21"),
    /** The caller's theme (owner, 24 October). */
    theme: since(z.enum(themes).optional(), "2026-10-21"),
  }),
  output: z.object({
    home_view: HomeView.nullable(),
    home: ResolvedHome,
    single_key_shortcuts: since(z.boolean(), "2026-10-21"),
    time_format: since(z.enum(timeFormats), "2026-10-21"),
    theme: since(z.enum(themes), "2026-10-21"),
  }),
  permissions: [],
  // A person's own preference changes no record.
  archived: "allowed",
  errors: ["home-view-unavailable"],
  description:
    "Sets the caller's own preferences: the home view they land on, the Inbox, My work, a project's cases, or a saved view of cases they can read, null returning them to the organization's default; whether the page's single-character keys act for them; how they read times, on a 24-hour or a 12-hour clock; and their theme, their system's light or dark, or always light or dark. Answers the choices and where they land now.",
});

export const markWorkSeen = contract({
  name: "mark-work-seen",
  group: "organization",
  kind: "write",
  tier: 1,
  since: "2026-10-21",
  idempotent: true,
  method: "POST",
  path: "/me/work-seen",
  input: z.strictObject({}),
  output: z.object({
    seen_at: z.string(),
    /** When the caller looked before this, which this visit's marks are against; null the first time. */
    previous: z.string().nullable(),
  }),
  permissions: [],
  archived: "allowed",
  description:
    "Records that the caller looked at My work now, so its rows say what is new or changed since. Their own, changing no record.",
});

/**
 * Getting started (wave 7, CMP-5): what a new Organization has done, read from its own state, so
 * each step ticks itself; shown until its first case.
 */
export const getStartChecklist = contract({
  name: "get-start-checklist",
  group: "organization",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/organization/start",
  input: z.strictObject({}),
  output: z.object({
    /** An open project, and the slug of the first, which the later steps link to; null without one. */
    project_slug: z.string().nullable(),
    /** A process enabled in an open project. */
    process: z.boolean(),
    /** A member besides the first. */
    invited: z.boolean(),
    /** A case started, after which the checklist is done. */
    case_started: z.boolean(),
  }),
  permissions: ["org.manage"],
  description:
    "What the organization has set up so far: an open project, a process that starts cases, another member, and a first case.",
});

export const listMembers = contract({
  name: "list-members",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/members",
  input: z.strictObject(pageInput),
  output: page(MemberRow),
  permissions: [],
  description: "The members of the organization.",
});

export const listActors = contract({
  name: "list-actors",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/actors",
  input: z.strictObject({ ids: z.array(rowId).max(200).optional(), ...pageInput }),
  output: page(ActorRow),
  permissions: [],
  description: "The actors of the organization, the system included, or those with the ids given.",
});

export const listRoles = contract({
  name: "list-roles",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/roles",
  input: z.strictObject(pageInput),
  output: page(RoleRow),
  permissions: [],
  description: "The roles of the organization and the permissions each grants.",
});

/**
 * The permissions an administrator switches on a Role (owner, 27 October): exporting lists as CSV
 * alone in this version, so a later one adds a key without a new operation. Every other permission
 * of a Role is as it was made.
 */
export const switchablePermissions = ["project.export"] as const;

/**
 * Switches a permission on one Role (wave 7, records-lists part 2), as Linear, Attio, and HubSpot
 * let an administrator keep export from a role: never the Admin Role's, which holds every
 * permission. Recorded in the audit log; it takes effect at the holders' next request.
 */
export const updateRole = contract({
  name: "update-role",
  group: "organization",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  sensitive: ["access"],
  idempotent: true,
  method: "PATCH",
  path: "/roles/{role_id}",
  input: z.strictObject({
    role_id: rowId,
    /** Each permission switched on (true) or off (false); one left out is kept as it is. */
    permissions: z.strictObject({ "project.export": z.boolean().optional() }),
  }),
  output: RoleRow,
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation: "Change what this role allows.",
  description:
    "Switches a permission on a role: project.export, exporting lists of cases and records and their insights as CSV, the one an administrator may take away in this version. Every holder of the role is held to it from their next request, and an export of theirs not yet downloaded is refused once they no longer hold it. The Admin role holds every permission and is refused. Recorded in the audit log.",
});

export const listProjects = contract({
  name: "list-projects",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects",
  input: z.strictObject({ include_archived: queryBoolean, ...pageInput }),
  output: page(ProjectRow),
  permissions: [],
  description: "The projects the caller can see; archived ones only with include_archived.",
});

export const getProject = contract({
  name: "get-project",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/projects/{project_id}",
  input: z.strictObject({ project_id: rowId }),
  output: ProjectDetail,
  permissions: ["project.read"],
  description: "One project, with its single audit watch, null when off.",
});

export const createProject = contract({
  name: "create-project",
  group: "organization",
  kind: "write",
  dryRun: true,
  tier: 2,
  method: "POST",
  path: "/projects",
  input: z.strictObject({
    name: named(),
    slug: slug.optional(),
  }),
  output: ProjectRow,
  status: 201,
  permissions: ["org.manage"],
  // It makes a project; there is none to be archived yet.
  archived: "allowed",
  confirmation: "Create the project {name}.",
  description:
    "Creates a project; its slug comes from its name unless given. A taken slug answers 409.",
});

export const updateProject = contract({
  name: "update-project",
  group: "organization",
  kind: "write",
  dryRun: true,
  tier: 2,
  idempotent: true,
  method: "PATCH",
  path: "/projects/{project_id}",
  input: z.strictObject({ project_id: rowId, name: named() }),
  output: ProjectRow,
  permissions: ["project.manage"],
  // Administration of the project itself, which an archived one still has.
  archived: "allowed",
  confirmation: "Rename the project to {name}.",
  description: "Renames a project.",
});

export const archiveProject = contract({
  name: "archive-project",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["removes"],
  method: "POST",
  path: "/projects/{project_id}/archive",
  input: z.strictObject({ project_id: rowId }),
  output: ProjectRow,
  permissions: ["project.manage"],
  // Archiving again answers the project as it is.
  archived: "allowed",
  confirmation: "Archive the project. Its cases stay readable and no case starts in it.",
  errors: ["project-has-open-cases"],
  destructive: true,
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
  input: z.strictObject({ project_id: rowId }),
  output: ProjectRow,
  permissions: ["project.manage"],
  // Bringing an archived project back is its purpose.
  archived: "allowed",
  confirmation: "Bring the project back.",
  description: "Brings an archived project back.",
});

/** A project administrator may run this too; the service checks it, since the projects come from the body. */
export const inviteMember = contract({
  name: "invite-member",
  group: "organization",
  kind: "write",
  dryRun: true,
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/members",
  input: z.strictObject({
    email: emailAddress,
    /** Optional since 2026-10-21: left out, the address names them ("jane.doe@" is Jane Doe). */
    display_name: named().optional(),
    grants: z.array(GrantInput).min(1).max(50),
  }),
  output: MemberRow,
  status: 201,
  permissions: ["project.manage"],
  // Membership is the organization's; a grant in an archived project changes no record.
  archived: "allowed",
  confirmation: "Invite {email}.",
  description:
    "Invites a person by email with the roles given; they become active on their first sign-in. Without a name, the part of the address before the @ names them, each word capitalized. A removed member's email brings that member back under the name they had, and one still invited is invited again. An active member's email answers 409.",
});

export const removeMember = contract({
  name: "remove-member",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/members/{member_id}/remove",
  input: z.strictObject({ member_id: rowId }),
  output: MemberRow,
  permissions: ["org.members.manage"],
  // Membership is the organization's and names no project.
  archived: "allowed",
  confirmation: "Remove this member. Their roles are revoked and they can no longer sign in.",
  errors: ["last-administrator"],
  destructive: true,
  description:
    "Removes a member and revokes their roles; their history stays theirs. Refused when it would leave no active member who can manage members.",
});

/** What inviting one address of a batch did: invited anew, invited again while invited, or a removed member brought back. */
export const inviteOutcomes = ["invited", "invited_again", "returned"] as const;

/**
 * Invites several people at once with the same roles, as one act (wave 7, admin walkthrough 2.3):
 * every address is checked first and every problem answered at once at its `emails.<i>`, so either
 * each is invited or none is. Its dry run answers what each address would become.
 */
export const inviteMembers = contract({
  name: "invite-members",
  group: "organization",
  kind: "write",
  dryRun: true,
  tier: 2,
  since: "2026-10-21",
  sensitive: ["access"],
  method: "POST",
  path: "/members/batch",
  input: z.strictObject({
    emails: z.array(emailAddress).min(1, "Enter an email address.").max(50),
    /** A name for a single address; left out, each address names its person. */
    display_name: named().optional(),
    grants: z.array(GrantInput).min(1).max(50),
  }),
  output: z
    .object({
      items: z.array(
        z.object({ email: z.string(), outcome: z.enum(inviteOutcomes), member: MemberRow }),
      ),
    })
    .meta({ id: "MembersInvited" }),
  status: 201,
  permissions: ["project.manage"],
  archived: "allowed",
  confirmation: "Invite these people.",
  description:
    "Invites each address with the roles given, in one transaction: an address already a member's, an outside participant's, or a removed member's the caller may not bring back is answered at its emails.<i> and no one is invited. A repeated address counts once; one still invited is invited again with the roles added. A name is for a single address.",
});

/**
 * One member, and for who manages members, what removing them would change, as a participant's
 * `disabling` says what disabling them would (wave 7, admin walkthrough 3.5): read by the removal's
 * confirmation and the member's page.
 */
export const getMember = contract({
  name: "get-member",
  group: "organization",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/members/{member_id}",
  input: z.strictObject({ member_id: rowId }),
  output: z
    .object({
      member: MemberRow,
      /**
       * To a holder of `org.members.manage` across the organization, while the member is not
       * removed: the open cases with work waiting on them, those where some step would then wait on
       * no one, the webhooks and chat accounts removing them turns off, and the sentence that says
       * it. Null otherwise.
       */
      removing: z
        .object({
          open_cases: z.int(),
          unasked_cases: z.int(),
          webhooks: z.int(),
          chat_accounts: z.int(),
          confirmation: z.string(),
        })
        .nullable(),
    })
    .meta({ id: "MemberDetail" }),
  permissions: [],
  description:
    "One member as list-members answers them, and to who manages members, what removing them would change: the open cases waiting on them, those that would then wait on no one, and the webhooks and chat accounts it turns off, with the sentence the removal confirms.",
});

/** Invites a person at a Party to act by link (2; docs/tenancy-and-authorization.md, Administration). */
export const inviteExternalParticipant = contract({
  name: "invite-external-participant",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["outside", "access"],
  method: "POST",
  path: "/records/{record_id}/participants",
  input: z.strictObject({
    record_id: rowId,
    email: emailAddress,
    display_name: named(),
  }),
  output: ParticipantRow,
  status: 201,
  permissions: ["org.members.manage"],
  // A party is the organization's and names no project.
  archived: "allowed",
  confirmation: "Each open case that asks for their party asks them by email.",
  description:
    "Invites a person at a party by email to act by link on what cases ask of them; it sends nothing until a case asks them. The same address for the same party brings them back. An address invited for another party, or a member's, answers 409.",
});

export const disableExternalParticipant = contract({
  name: "disable-external-participant",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/participants/{actor_id}/disable",
  input: z.strictObject({ actor_id: rowId }),
  output: ParticipantRow,
  permissions: ["org.members.manage"],
  archived: "allowed",
  confirmation: "Disable this person. Their links stop working, and no open case asks them again.",
  destructive: true,
  description:
    "Disables a person invited for a party: their links stop working, and no open case asks them again. Inviting the address again brings them back.",
});

export const listRoleGrants = contract({
  name: "list-role-grants",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/role-grants",
  input: z.strictObject({
    member_id: rowId.optional(),
    project_id: rowId.optional(),
    ...pageInput,
  }),
  output: page(RoleGrantRow),
  permissions: [],
  description:
    "The role grants in force, of one member or in one project (organization-wide grants included) when named.",
});

export const grantRole = contract({
  name: "grant-role",
  group: "organization",
  kind: "write",
  dryRun: true,
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/role-grants",
  input: z.strictObject({
    member_id: idOf("Choose a member."),
    ...GrantInput.shape,
    /** Why, kept in the audit entry (wave 7, SA-1). */
    reason: since(recordedReason, "2026-10-21"),
  }),
  output: RoleGrantWritten,
  permissions: ["project.manage"],
  // Who may act is administration, not a record of the project.
  archived: "allowed",
  confirmation: "Grant this role.",
  description:
    "Grants a role to a member, in one project or across the organization; an identical grant in force is answered as it is. A role with an organization permission is granted across the organization only.",
});

export const revokeRole = contract({
  name: "revoke-role",
  group: "organization",
  kind: "write",
  dryRun: true,
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/role-grants/{role_grant_id}/revoke",
  input: z.strictObject({
    role_grant_id: rowId,
    /** Why, kept in the audit entry (wave 7, SA-1). */
    reason: since(recordedReason, "2026-10-21"),
  }),
  output: RoleGrantRow,
  permissions: ["project.manage"],
  // Who may act is administration, not a record of the project.
  archived: "allowed",
  confirmation: "Revoke this role.",
  errors: ["last-administrator"],
  destructive: true,
  description:
    "Revokes a role grant; who the open cases ask changes at once. Granting the same role again undoes it. Refused when it would leave no active member who can manage members.",
});

/**
 * Changes a member's role in one place, as one act (wave 7, admin walkthrough 3.1): the grant is
 * revoked and the new role granted at the same instant, recorded once as `role.changed`, and the
 * open cases re-routed after the Undo window, as a revoke's are.
 */
export const changeRole = contract({
  name: "change-role",
  group: "organization",
  kind: "write",
  dryRun: true,
  tier: 2,
  since: "2026-10-21",
  sensitive: ["access"],
  method: "POST",
  path: "/role-grants/{role_grant_id}/change",
  input: z.strictObject({
    role_grant_id: rowId,
    role_id: idOf("Choose a role."),
    /** Why, kept in the audit entry. */
    reason: recordedReason,
  }),
  output: RoleGrantWritten,
  permissions: ["project.manage"],
  archived: "allowed",
  confirmation: "Change this role.",
  errors: ["last-administrator"],
  destructive: true,
  description:
    "Changes a role grant to another role in the same place: the grant is revoked and the new role granted at the same instant, recorded once, and who the open cases ask changes ten seconds later, so changing it back inside that window re-routes nothing. The same role answers the grant as it is; a member who already holds the new role there keeps that grant. `added` says whether the change made the grant it answers. Refused when it would leave no active member who can manage members.",
});

/** What `export-members` keeps, as the members table searches and filters. */
const exportInput = z.strictObject({
  /** Members whose name or email holds this, as the table's search. */
  q: searchQuery.optional(),
  status: z.enum(memberStatuses).optional(),
});

/**
 * The members as a CSV file, as Linear's Export CSV and Notion's export of members (wave 7, SA-2):
 * a soft write, since the export is recorded in the audit log with who made it and what it held.
 */
export const exportMembers = contract({
  name: "export-members",
  group: "organization",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  method: "POST",
  // It sends every member's address out of the organization, so an outside client's call is drafted.
  sensitive: ["outside"],
  path: "/members/export",
  input: exportInput,
  output: z
    .object({
      filename: z.string(),
      /** Name, email, status, roles, joined, and last seen, one member a line after the header. */
      csv: z.string(),
      count: z.int(),
    })
    .meta({ id: "MembersExport" }),
  permissions: ["org.members.manage"],
  archived: "allowed",
  confirmation: "Export the members as CSV.",
  description:
    "The members as CSV, those whose name or email holds `q` and of the status named when given, each with their roles, when they joined, and when they were last seen. Recorded in the audit log.",
});

/** Renames the caller (wave 7, SA-13), as Linear's Profile edits a person's own full name. */
export const updateMyProfile = contract({
  name: "update-my-profile",
  group: "organization",
  kind: "write",
  tier: 1,
  since: "2026-10-21",
  idempotent: true,
  method: "PATCH",
  path: "/me",
  input: z.strictObject({ display_name: named() }),
  output: z.object({ display_name: z.string() }).meta({ id: "MyProfile" }),
  permissions: [],
  // A person's own name changes no record of a project.
  archived: "allowed",
  confirmation: "Change your name to {display_name}.",
  description:
    "Changes the caller's own name, which every page, notice, and history entry shows. Recorded in the audit log.",
});

/**
 * Signs the caller out everywhere but here (wave 7, SA-13), as Slack's "Sign out all other
 * sessions": every other OfRecord session of theirs ends at once. Their connected clients are
 * ended in Connected clients.
 */
export const endOtherSessions = contract({
  name: "end-other-sessions",
  group: "organization",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  sensitive: ["access"],
  idempotent: true,
  method: "POST",
  path: "/me/sessions/end-others",
  input: z.strictObject({}),
  output: z.object({ ended: z.int() }).meta({ id: "EndedSessions" }),
  permissions: [],
  archived: "allowed",
  confirmation:
    "Sign out of every other session in this organization. Anyone signed in as you elsewhere must sign in again; connected apps and assistants stay connected.",
  description:
    "Ends every other browser session of the caller's in this organization, on other browsers and devices, and answers how many; connected MCP and OAuth clients keep their connections, which the caller disconnects on their own. Called from an MCP client or an App, which has no browser session, it ends every one of the caller's browser sessions, so it is asked first there. Recorded in the audit log.",
});

/** Who outside the organization acts by link, across every party (wave 7, SET-X4). */
export const listParticipants = contract({
  name: "list-participants",
  group: "organization",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/participants",
  input: z.strictObject({
    /** Enabled people by default; `disabled`, those whose links were stopped; `any`, both. */
    status: z.enum(["enabled", "disabled", "any"]).default("enabled"),
    q: searchQuery.optional(),
    ...pageInput,
  }),
  output: page(ParticipantListRow),
  permissions: ["org.members.manage"],
  description:
    "The people outside the organization invited for a party to act by link, those whose name, email, or party holds `q`, the enabled first: their party, when a case last asked them and when they last acted, and what disabling one would close.",
});

/** How busy each project is, as the projects list shows it (wave 7, SA-10). */
export const listProjectCounts = contract({
  name: "list-project-counts",
  group: "organization",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/project-counts",
  input: z.strictObject({}),
  output: z
    .object({
      items: z.array(
        z.object({
          project_id: z.string(),
          /** Open cases the caller can read. */
          open_cases: z.int(),
          processes: z.int(),
          /** Members holding a role in the project itself, not across the organization. */
          people: z.int(),
        }),
      ),
    })
    .meta({ id: "ProjectCounts" }),
  permissions: [],
  description:
    "For each project the caller can see: how many open cases they can read, its processes not archived, and how many members hold a role in it.",
});

/**
 * A domain an organization lets people join by (owner, 22 October; review B1): verified by the TXT
 * record `record` at the domain (`dns`) or by the adding administrator's own verified address
 * there (`address`); one still waiting for its record lets no one in.
 */
export const JoinDomain = z
  .object({
    domain: z.string(),
    verified_by: z.enum(["address", "dns"]).nullable(),
    verified_at: z.string().nullable(),
    /** The TXT record to publish at the domain: `ofrecord-domain-verification=<token>`. */
    record: z.string(),
  })
  .meta({ id: "JoinDomain" });

/**
 * Joining by email domain (owner, 22 October), as Linear's allowed email domains and Slack's
 * approved domains: the domains, the role people who join get across the organization, the domain
 * of the caller's own verified address when it is on no public list, and whether this deployment
 * offers the sign-up page people join from.
 */
export const JoinDomains = z
  .object({
    domains: z.array(JoinDomain),
    role_id: z.string().nullable(),
    own_domain: z.string().nullable(),
    offered: z.boolean(),
    /** Whether this deployment can read a domain's TXT records. */
    dns: z.boolean(),
  })
  .meta({ id: "JoinDomains" });

/** A domain as typed: lowercase letters, digits, dots and dashes, with a dot. */
const joinDomain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, { error: "Type a domain, such as agency.org." })
  .max(253);

export const getJoinDomains = contract({
  name: "get-join-domains",
  group: "organization",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/organization/join-domains",
  input: z.strictObject({}),
  output: JoinDomains,
  permissions: ["org.manage"],
  description:
    "The email domains whose verified addresses may join the organization, each verified or waiting for its TXT record, the role people who join get, and the caller's own domain.",
});

export const addJoinDomain = contract({
  name: "add-join-domain",
  group: "organization",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  // Who may join and with what role is access.
  sensitive: ["access"],
  method: "POST",
  path: "/organization/join-domains",
  input: z.strictObject({
    domain: joinDomain,
    /** The role people who join get; required while the organization has none. */
    role_id: rowId.optional(),
  }),
  output: JoinDomains,
  permissions: ["org.manage", "org.members.manage"],
  archived: "allowed",
  confirmation: "Let anyone with a verified address at this domain join, with this role.",
  errors: ["join-domain-public", "join-domain-taken"],
  description:
    "Adds an email domain people may join by. It is verified at once when the caller's own verified address is there and the domain is on no public list; otherwise it waits for its TXT record (verify-join-domain). A free or public mail service's domain is refused, and so is one another organization has verified. Recorded in the audit log.",
});

export const verifyJoinDomain = contract({
  name: "verify-join-domain",
  group: "organization",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  sensitive: ["access"],
  idempotent: true,
  method: "POST",
  path: "/organization/join-domains/{domain}/verify",
  input: z.strictObject({ domain: joinDomain }),
  output: JoinDomains,
  permissions: ["org.manage", "org.members.manage"],
  archived: "allowed",
  confirmation: "Check the domain's TXT record and, when it is there, let people at it join.",
  errors: ["join-domain-unverified", "join-domain-taken"],
  description:
    "Looks up the domain's TXT records and verifies it when one is `ofrecord-domain-verification=<token>` with the token get-join-domains shows. Recorded in the audit log.",
});

export const removeJoinDomain = contract({
  name: "remove-join-domain",
  group: "organization",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  sensitive: ["access"],
  idempotent: true,
  method: "DELETE",
  path: "/organization/join-domains/{domain}",
  input: z.strictObject({ domain: joinDomain }),
  output: JoinDomains,
  permissions: ["org.manage", "org.members.manage"],
  archived: "allowed",
  confirmation: "Stop letting people at this domain join. Those who joined stay members.",
  description:
    "Removes a domain people may join by; members who joined by it stay. Recorded in the audit log.",
});

export const updateJoinRole = contract({
  name: "update-join-role",
  group: "organization",
  kind: "write",
  tier: 2,
  since: "2026-10-21",
  sensitive: ["access"],
  idempotent: true,
  method: "PATCH",
  path: "/organization/join-domains",
  input: z.strictObject({ role_id: rowId }),
  output: JoinDomains,
  permissions: ["org.manage", "org.members.manage"],
  archived: "allowed",
  confirmation: "Give people who join by their address's domain this role.",
  description:
    "Sets the role people who join by their address's domain are granted across the organization: never one that manages or administers anything. Recorded in the audit log.",
});

/** Renames the Organization (wave 7, SA-8), as Linear's Workspace page names its workspace. */
export const updateOrganization = contract({
  name: "update-organization",
  group: "organization",
  kind: "write",
  dryRun: true,
  tier: 2,
  since: "2026-10-21",
  // The name every invitation and notice carries: drafted, as the organization's settings are.
  sensitive: ["access"],
  idempotent: true,
  method: "PATCH",
  path: "/organization",
  input: z.strictObject({
    name: named(),
    /**
     * A short name for where space is short, such as who an outside participant's email is from,
     * "Kettle Basin via OfRecord"; null clears it, absent keeps it (wave 7, outside O1).
     */
    short_name: since(named("short name", 40).nullable().optional(), "2026-10-21"),
  }),
  output: z
    .object({
      id: z.string(),
      name: z.string(),
      short_name: since(z.string().nullable(), "2026-10-21"),
      slug: z.string(),
    })
    .meta({ id: "OrganizationRow" }),
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation: "Name the organization {name}, and set its short name where one is given.",
  description:
    "Renames the organization, and sets its short name, which outside people's emails come from. Its slug, in every address, was set when it was made and does not change.",
});

const ceiling = z.enum(checksCeilings);

/** The most closed days a working calendar lists. */
const MAX_CLOSED_DAYS = 100;

/**
 * The Organization's working calendar (docs/process-definition.md, Deadlines): the time zone its
 * days are counted in, its working days of the week, 0 Sunday to 6 Saturday, the holidays it skips
 * (`us_federal_dc` adds Inauguration Day, for the Washington, DC, area), and its own closed days.
 * Deadlines in business days, and from a fact, count in it.
 */
const WorkingCalendar = z
  .strictObject({
    // One validator for every time zone the API takes (inputs.ts), its length capped (N5).
    time_zone: z.string().refine(isTimeZone, "Choose a time zone such as Europe/London."),
    working_days: z
      .array(z.int().min(0).max(6))
      .min(1, "Choose at least one working day.")
      .max(7, "Name each working day once.")
      .refine((days) => new Set(days).size === days.length, "Name each working day once."),
    holidays: z.enum(holidaySets),
    /**
     * The Organization's own closed days besides the holidays, as dates: an executive order's
     * extra day off, a weather closure. Sorted and kept once each; none when left out.
     */
    closed_days: z
      .array(isoDate)
      .max(MAX_CLOSED_DAYS, `List ${MAX_CLOSED_DAYS} or fewer closed days.`)
      .refine((d) => new Set(d).size === d.length, "Name each closed day once.")
      .default([]),
  })
  .meta({ id: "WorkingCalendar" });

/**
 * A change of the working calendar (the owner's walkthrough of 22 October; review S4): each part
 * given replaces that part and the rest stay, so a change of one part never overwrites another
 * made meanwhile.
 */
const WorkingCalendarChange = z.strictObject({
  time_zone: WorkingCalendar.shape.time_zone.optional(),
  working_days: WorkingCalendar.shape.working_days.optional(),
  holidays: WorkingCalendar.shape.holidays.optional(),
  closed_days: WorkingCalendar.shape.closed_days.unwrap().optional(),
});

/** A count of working days in a reminder default, from `min`. */
const days = (min: number, what: string) =>
  z
    .int("Enter a whole number of business days.")
    .min(min, `${what} is ${min} or more business days.`)
    .max(365, `${what} is 365 or fewer business days.`);

/**
 * Reminders as three numbers and a cap (docs/process-definition.md, Reminders): the first after
 * `first_after_days` working days, then every `every_days`, a warning `warn_before_days` before the
 * deadline (0: none), at most `max` to one assignment (0: none).
 */
const RemindersSetting = z
  .strictObject({
    first_after_days: days(1, "The first reminder"),
    every_days: days(1, "The time between reminders"),
    warn_before_days: days(0, "The warning"),
    max: z
      .int("Enter a whole number of reminders.")
      .min(0, "Enter 0 or more reminders.")
      .max(20, "Enter 20 or fewer reminders."),
  })
  .meta({ id: "RemindersSetting" });

/**
 * The Organization's meeting settings (wave 6; ADR 0018, section 6): capture, the assistant in
 * meetings, the capture rules, the notice, and how members acknowledge. Each is null until set, and
 * then the deployment's default applies.
 */
const MeetingSettings = z
  .strictObject({
    capture: z.enum(meetingCaptureSettings).nullable(),
    ai: z.enum(meetingAiSettings).nullable(),
    capture_rules: z
      .array(CaptureRule)
      .max(50)
      .refine((rules) => new Set(rules.map((r) => r.id)).size === rules.length, {
        error: "Give each capture rule its own id.",
      })
      .nullable(),
    notice_text: z.string().trim().min(1).max(2000).nullable(),
    acknowledgement: z.enum(meetingAcknowledgements).nullable(),
    /** Whether people may connect their own calendar, read only (wave 6, slice C). */
    calendar_reading: z.boolean().nullable(),
    /**
     * The Microsoft tenant OfRecord's app reads for the organization, claimed only by
     * `connect-microsoft-tenant`, never set here (static review SB-1).
     */
    teams_tenant_id: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        "Enter the tenant id, such as 72f988bf-86f1-41af-91ab-2d7cd011db47.",
      )
      .nullable(),
  })
  .meta({ id: "MeetingSettings" });

/** What each meeting setting is in this deployment while the Organization leaves it unset. */
const MeetingSettingsDefault = z
  .object({
    capture: z.enum(meetingCaptureSettings),
    ai: z.enum(meetingAiSettings),
    capture_rules: z.array(CaptureRule),
    notice_text: z.string(),
    acknowledgement: z.enum(meetingAcknowledgements),
    calendar_reading: z.boolean(),
    teams_tenant_id: z.string().nullable(),
  })
  .meta({ id: "MeetingSettingsDefault" });

/**
 * The Organization's settings (docs/api-surface.md, Organization). `checks_ceiling` is as stored,
 * null when unset; the rest are display fields: what unset means in this deployment, the profile's
 * value, and the lowest of the three with the adapter's ceiling, which is in force.
 */
const OrganizationSettings = z
  .object({
    checks_ceiling: ceiling.nullable(),
    checks_ceiling_default: ceiling,
    checks_ceiling_profile: ceiling,
    checks_ceiling_in_force: ceiling,
    /**
     * The working calendar in force, set when the organization was made from its creator's time
     * zone, Monday to Friday, and the zone's country's holidays (owner, 22 October). Never null
     * since then; the schema keeps null so the shared calendar shape stays as released.
     */
    calendar: WorkingCalendar.nullable(),
    /** The default reminders as set; null when unset, and `reminders_default` applies. */
    reminders: RemindersSetting.nullable(),
    /** What a Process that sets no reminders gets while the Organization sets none. */
    reminders_default: RemindersSetting,
    /** The meeting settings as set, each null when unset (wave 6). */
    meetings: MeetingSettings,
    meetings_default: MeetingSettingsDefault,
    /**
     * The assistant (wave 6): the Organization's own choice, null when it made none; what no
     * choice means here; whether the deployment serves it at all; and whether it is on.
     */
    assistant_enabled: z.boolean().nullable(),
    assistant_enabled_default: z.boolean(),
    assistant_available: z.boolean(),
    assistant_in_force: z.boolean(),
    /**
     * The Case mailbox (wave 6, slice K2): a shared mailbox in the Organization's Microsoft tenant
     * that mail forwarded or copied to `<local>+<project>-<number>@<domain>` lands on that case
     * from; null, none. Whether this deployment can read one is `case_mailbox_available`.
     */
    case_mailbox: z.string().nullable(),
    case_mailbox_available: z.boolean(),
    /** Where a member who chose none lands; null, the Inbox (wave 7, OWN-1). */
    default_home_view: since(HomeView.nullable(), "2026-10-21"),
  })
  .meta({ id: "OrganizationSettings" });

/** A shared mailbox's address: no plus part, since that names a case. */
const caseMailbox = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^[a-z0-9._%-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/,
    "Enter the shared mailbox's address, such as cases@agency.gov, without a plus.",
  );

export const getOrganizationSettings = contract({
  name: "get-organization-settings",
  group: "organization",
  kind: "read",
  tier: 1,
  method: "GET",
  path: "/organization/settings",
  input: z.strictObject({}),
  output: OrganizationSettings,
  permissions: [],
  description:
    "The organization's settings: the check ceiling as set, null when unset, with what unset means, the profile's ceiling, and the ceiling in force; the working calendar in force, set when the organization was made; the default reminders as set, with the deployment's; and the meeting settings as set, with the deployment's.",
});

export const updateOrganizationSettings = contract({
  name: "update-organization-settings",
  group: "organization",
  kind: "write",
  dryRun: true,
  tier: 2,
  sensitive: ["access"],
  idempotent: true,
  method: "PATCH",
  path: "/organization/settings",
  input: z.strictObject({
    checks_ceiling: ceiling.nullable().optional(),
    /**
     * The parts of the working calendar given; each left out stays as it is. Null, which unset it
     * before every organization had one (2026-10-11), is refused: it is never unset now.
     */
    calendar: WorkingCalendarChange.nullable().optional(),
    reminders: RemindersSetting.nullable().optional(),
    /** The meeting settings given; each null unsets it, each left out keeps it (wave 6). */
    meetings: MeetingSettings.omit({ teams_tenant_id: true }).partial().optional(),
    /** Turns the assistant on or off for the organization; null unsets it, so the default applies. */
    assistant_enabled: z.boolean().nullable().optional(),
    /** The Case mailbox's address; null, none (wave 6). */
    case_mailbox: caseMailbox.nullable().optional(),
    /** Where a member who chose none lands; null, the Inbox (wave 7). */
    default_home_view: since(HomeViewInput.nullable().optional(), "2026-10-21"),
  }),
  output: OrganizationSettings,
  permissions: ["org.manage"],
  // No project is named.
  archived: "allowed",
  confirmation: "Change the organization's settings.",
  errors: ["checks-ceiling-above-profile", "home-view-unavailable"],
  description:
    "Sets each setting given and leaves the rest: the check ceiling for the organization, never above the profile's, null unsetting it so the deployment's default applies; each part of the working calendar given, the others kept, a change reaching the cases started after it until recompute-deadlines moves the open ones; the default reminders, null unsetting them; the meeting settings, each change audited; whether the assistant serves the organization, under the deployment's; the Case mailbox mail forwarded to a case lands from; and the home view a member who chose none lands on.",
});

export const connectMicrosoftTenant = contract({
  name: "connect-microsoft-tenant",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "POST",
  path: "/organization/microsoft-tenant",
  input: z.strictObject({}),
  output: z.object({
    /** Entra's admin consent page, where the browser goes; it returns to OfRecord to finish. */
    authorize_url: z.string(),
  }),
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation: "Connect the organization's Microsoft tenant.",
  errors: ["microsoft-tenant-unavailable", "microsoft-tenant-taken"],
  description:
    "Starts connecting the organization's Microsoft tenant: the administrator consents to OfRecord's app on Microsoft's page, then signs in to that tenant, and OfRecord keeps the tenant only when Microsoft's sign-in names it and the app then holds access there. One organization holds a tenant at a time.",
});

export const disconnectMicrosoftTenant = contract({
  name: "disconnect-microsoft-tenant",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  method: "DELETE",
  path: "/organization/microsoft-tenant",
  input: z.strictObject({}),
  output: OrganizationSettings,
  permissions: ["org.manage"],
  archived: "allowed",
  idempotent: true,
  destructive: true,
  confirmation: "Disconnect the organization's Microsoft tenant.",
  description:
    "Forgets the organization's Microsoft tenant, audited: OfRecord's app no longer reads its Teams meetings, messages, or mail for the organization, and another organization may connect it.",
});

export const recomputeDeadlines = contract({
  name: "recompute-deadlines",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["irreversible"],
  method: "POST",
  path: "/organization/recompute-deadlines",
  input: z.strictObject({
    /** Count what would move and change nothing, so the person can confirm the number first. */
    dry_run: z.boolean().optional(),
  }),
  output: z.object({
    /** The open cases moved onto the Organization's calendar. */
    cases: z.int(),
    /** The open deadlines that fell on another instant once counted in it. */
    moved: z.int(),
  }),
  permissions: ["org.manage"],
  archived: "allowed",
  confirmation: "Count the open deadlines again in the organization's working calendar.",
  description:
    "Moves every open case onto the organization's working calendar and counts its open deadlines again in it, recorded with how many moved. With dry_run it only counts what would move and changes nothing. A change of the calendar otherwise reaches only cases started after it.",
});

export const updateProjectAuditWatch = contract({
  name: "update-project-audit-watch",
  group: "organization",
  kind: "write",
  tier: 2,
  sensitive: ["access"],
  idempotent: true,
  method: "PATCH",
  path: "/projects/{project_id}/audit-watch",
  input: z.strictObject({
    project_id: rowId,
    audit_watch: z
      .strictObject({ process_id: idOf("Choose a process."), starts_cases: z.boolean() })
      .nullable(),
  }),
  output: ProjectDetail,
  permissions: ["project.manage"],
  // Turning the watch off is administration an archived project still has.
  archived: "allowed",
  confirmation: "Change how this project watches single audits.",
  errors: ["registry-unavailable", "attribute-missing", "intake-check-required"],
  description:
    "Sets the project's single audit watch: the process whose records the System keeps from the FAC, and whether it starts each subrecipient's next audit year. Null turns it off.",
});

/** How members sign in, the identity provider's kind as the deployment profile names it. */
export const signInProviders = ["oidc", "workos"] as const;

/**
 * How people sign in here (wave 7, SA-14; DECISIONS.md, "How people sign in"), read from the
 * deployment profile, as Linear's Security page and Slack's Authentication page state their rules:
 * nothing in it is set here, and single sign-on and directory sync are set up with OfRecord.
 */
export const getSignInSettings = contract({
  name: "get-sign-in-settings",
  group: "organization",
  kind: "read",
  tier: 1,
  since: "2026-10-21",
  method: "GET",
  path: "/sign-in-settings",
  input: z.strictObject({}),
  output: z
    .object({
      /** The identity provider members sign in through: OpenID Connect, or WorkOS. */
      provider: z.enum(signInProviders),
      /** The host of the provider's issuer, as members see it when they sign in. */
      issuer_host: z.string(),
      /** Members join only by invitation, becoming members at their first sign-in. */
      invitation_only: z.boolean(),
      /** How long a session lasts before members sign in again. */
      session_hours: z.int(),
      /** In the last 30 days: sign-ins, and how many used more than one factor. */
      recent_sign_ins: z.object({ total: z.int(), multi_factor: z.int() }),
      /** Whether every decision needs a member signed in, rather than an emailed link alone. */
      decisions_need_sign_in: z.boolean(),
      /** Whether outside participants act through links sent to their email. */
      outside_participant_links: z.boolean(),
    })
    .meta({ id: "SignInSettings" }),
  permissions: ["org.manage"],
  description:
    "How members and outside participants sign in, from the deployment profile: the identity provider, invitation-only membership, session length, recent sign-ins with more than one factor, and whether decisions need signing in. Nothing in it is set here.",
});

export const organizationContracts = [
  whoami,
  updateMyPreferences,
  markWorkSeen,
  getStartChecklist,
  updateMyProfile,
  endOtherSessions,
  getJoinDomains,
  addJoinDomain,
  verifyJoinDomain,
  removeJoinDomain,
  updateJoinRole,
  listMembers,
  listActors,
  listRoles,
  updateRole,
  listProjects,
  listProjectCounts,
  getProject,
  createProject,
  updateProject,
  archiveProject,
  restoreProject,
  inviteMember,
  inviteMembers,
  getMember,
  removeMember,
  listRoleGrants,
  grantRole,
  revokeRole,
  changeRole,
  exportMembers,
  updateOrganization,
  inviteExternalParticipant,
  disableExternalParticipant,
  listParticipants,
  getOrganizationSettings,
  updateOrganizationSettings,
  recomputeDeadlines,
  connectMicrosoftTenant,
  disconnectMicrosoftTenant,
  updateProjectAuditWatch,
  getSignInSettings,
];
