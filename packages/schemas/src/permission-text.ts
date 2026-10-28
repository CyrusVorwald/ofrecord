import type { PermissionName } from "./lists.ts";

/**
 * What each permission lets its holder do, in one plain sentence (wave 7, SA-4), from the table in
 * docs/tenancy-and-authorization.md, Permissions and Roles, as GitHub describes each role where it
 * is chosen. The Roles page, the grant form, and the organization export read these, so the
 * product and the API say one thing.
 */
export const permissionText: Record<PermissionName, string> = {
  "org.manage": "Changes the organization's settings and roles, and creates projects.",
  "org.members.manage":
    "Invites and removes members, and grants and revokes any role anywhere in the organization.",
  "org.definitions.manage":
    "Changes the organization's own policies, objects, forms, and document types.",
  "org.audit.read": "Reads and exports the audit log.",
  "org.records.manage":
    "Places and releases legal holds, and exports what a hold covers, each act recorded.",
  "project.manage":
    "Renames and archives a project, invites members into it, and grants its roles that carry no organization permission.",
  "project.definitions.manage": "Changes a project's processes, objects, forms, and policies.",
  "project.read":
    "Reads their own cases: those they started or are or were asked on, and what belongs to them.",
  "project.cases.read_all": "Reads every case of a project, not only their own.",
  "project.write": "Starts cases, sets facts, adds documents and evidence, and comments.",
  "project.assignments.complete": "Decides what they are asked to decide.",
  "project.assignments.manage": "Reassigns anyone's assignment, and delegates for another member.",
  "project.route": "Adds, removes, and reopens requirements, and closes and reopens cases.",
  "project.waive": "Waives a mandatory or standard requirement, with a reason.",
  "project.audit_package.generate": "Generates audit packages.",
  "project.override": "Sets aside a veto, with a reason.",
  "project.export":
    "Exports lists of cases and records and their insights as CSV, and audit packages of several cases.",
};

/**
 * Whether a role is granted across the organization only: one with an organization permission,
 * as `grant-role` and `invite-member` hold it (docs/tenancy-and-authorization.md, Administration).
 */
export const organizationOnly = (permissions: readonly string[]): boolean =>
  permissions.some((p) => p.startsWith("org."));

/**
 * Whether people who join by their address's domain may be granted a role (owner, 22 October;
 * review S3): none that administers the organization or manages anything in a project, since no
 * person chose them, as Linear and Slack make a domain's joiners plain members.
 */
export const joinableRole = (permissions: readonly string[]): boolean =>
  !organizationOnly(permissions) && !permissions.some((p) => p.endsWith(".manage"));

/** What the server answers a project grant of such a role, said before anyone sends one. */
export const organizationOnlyText = (role: string): string =>
  `${role} is granted across the organization.`;

/** The phrases a role's line is made of, most telling first, each with when it applies. */
const phrases: [string, (has: (p: PermissionName) => boolean) => boolean][] = [
  ["reads the audit log", (has) => has("org.audit.read")],
  ["manages legal holds", (has) => has("org.records.manage")],
  ["administers a project", (has) => has("project.manage")],
  ["changes its processes", (has) => has("project.definitions.manage")],
  ["decides what they are asked", (has) => has("project.assignments.complete")],
  ["starts cases", (has) => has("project.write") && !has("project.assignments.complete")],
  ["reads every case", (has) => has("project.cases.read_all")],
  ["reads their own cases", (has) => has("project.read") && !has("project.cases.read_all")],
];

/** "a", "a and b", "a, b, and c". */
const listed = (parts: string[]) =>
  parts.length < 3 ? parts.join(" and ") : `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}`;

/**
 * A role's one line, from the most telling of what it holds, as GitHub's role picker says each
 * role in a phrase: administering first, then deciding, then reading.
 */
export function roleSummary(permissions: readonly string[]): string {
  const has = (p: PermissionName) => permissions.includes(p);
  if (has("org.manage") || has("org.members.manage")) return "Administers the organization.";
  const parts = phrases.filter(([, applies]) => applies(has)).map(([phrase]) => phrase);
  if (parts.length === 0) return "Holds no permission yet.";
  const sentence = listed(parts);
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}
