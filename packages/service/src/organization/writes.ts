import { uuidv7 } from "@ofrecord/db/ids";
import type { PermissionName } from "@ofrecord/schemas/lists";
import { slugOf } from "@ofrecord/schemas/slug";
import { sql } from "drizzle-orm";
import { ServiceError, slugTaken } from "../errors.ts";
import type { OutboundEvent } from "../events.ts";
import { reprojectOpenCases } from "../jobs/kinds/rebuild-projections.ts";
import type { Scope } from "../scope.ts";
import { one, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";

/**
 * The Organization's own writes that its creation, sign-in, the administration operations, and the
 * seed share: Roles, Projects, Members, and their grants (docs/tenancy-and-authorization.md).
 */

/**
 * The Role with a name, created with `permissions` when the Organization has none; an existing
 * Role keeps its own. Answers its id.
 */
export async function ensureRole(
  tx: Tx,
  scope: { organizationId: string; actorId: string },
  name: string,
  permissions: readonly PermissionName[],
  builtin = false,
): Promise<string> {
  const existing = await one<{ id: string }>(tx, sql`SELECT id FROM roles WHERE name = ${name}`);
  if (existing) return existing.id;
  const id = uuidv7();
  await tx.execute(
    sql`INSERT INTO roles (id, organization_id, name, permissions, is_builtin, created_by_actor_id)
        VALUES (${id}, ${scope.organizationId}, ${name}, ${textArray(permissions)}, ${builtin}, ${scope.actorId})`,
  );
  return id;
}

/** A Project, its slug derived from its name when none is given; a taken slug answers 409. */
export async function insertProject(
  tx: Tx,
  scope: { organizationId: string; actorId: string },
  input: { name: string; slug?: string | undefined },
): Promise<string> {
  const slug = input.slug ?? slugOf(input.name, "project");
  const inserted = await one<{ id: string }>(
    tx,
    sql`INSERT INTO projects (id, organization_id, name, slug, created_by_actor_id)
        VALUES (${uuidv7()}, ${scope.organizationId}, ${input.name}, ${slug}, ${scope.actorId})
        ON CONFLICT (organization_id, slug) DO NOTHING RETURNING id`,
  );
  if (!inserted) throw slugTaken("project", slug, null, "");
  return inserted.id;
}

export interface MemberInput {
  email: string;
  displayName: string;
  /** The clock's time, for the repair that tells an active Member of waiting work. */
  now: Date;
  issuer?: string;
  subject?: string;
  status?: "invited" | "active";
  /** Role grants, Organization-wide when `projectId` is null. */
  grants: { roleId: string; projectId: string | null }[];
}

/**
 * A name from an address, for a person invited without one (wave 7, SA-2): the part before the @,
 * split at dots, dashes, underscores, and pluses, each word capitalized: "jane.doe@" is Jane Doe.
 */
export const nameFromEmail = (email: string): string =>
  (email.split("@")[0] ?? email)
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ") || email;

/**
 * An invited Member has no claims yet; the placeholders keep `(issuer, subject)` unique per
 * Organization and stay non-empty, since the pre-session policy reads settings through NULLIF.
 */
export const placeholder = (email: string) => ({ issuer: "invited", subject: email.toLowerCase() });

/**
 * An active Member's grants re-project the open Cases they reach, every Project's when one grant is
 * Organization-wide, in a job run once the change commits. Nothing happens without grants.
 */
export async function reprojectForGrants(
  tx: Tx,
  scope: Scope,
  grants: { projectId: string | null }[],
  options: { runAt?: Date } = {},
): Promise<void> {
  if (grants.length === 0) return;
  await reprojectOpenCases.enqueue(
    tx,
    scope,
    {
      project_ids: grants.some((g) => g.projectId === null)
        ? null
        : grants.map((g) => g.projectId as string),
    },
    options.runAt ? { runAt: options.runAt } : {},
  );
}

/**
 * A Member's change, read by every Member of the Organization (docs/api-surface.md, Events): the
 * shape `record` gives a member, for the writes outside an operation, a domain join and an
 * invitation taken at first sign-in, which write it with `writeEvents`.
 */
export const memberChanged = (memberId: string, actorId: string): OutboundEvent => ({
  type: "member.changed",
  subjectId: memberId,
  projectId: null,
  payload: { actor_id: actorId },
});

export async function insertMember(
  tx: Tx,
  input: MemberInput & { organizationId: string; by: string },
): Promise<{ actorId: string; memberId: string }> {
  const made = await insertMemberRows(tx, input);
  await addGrants(
    tx,
    { organizationId: input.organizationId, actorId: input.by, now: input.now },
    made.memberId,
    input.grants,
  );
  return made;
}

/**
 * A new Member's Actor and row, without grants: what only whoever manages members, or the System,
 * may write (review R3-4), so a Project's administrator's invitation writes them as the System.
 */
export async function insertMemberRows(
  tx: Tx,
  input: Omit<MemberInput, "grants"> & { organizationId: string; by: string },
): Promise<{ actorId: string; memberId: string }> {
  const actorId = uuidv7();
  const memberId = uuidv7();
  const claims =
    input.issuer && input.subject
      ? { issuer: input.issuer, subject: input.subject }
      : placeholder(input.email);
  await tx.execute(
    sql`INSERT INTO actors (id, organization_id, kind, display_name, created_by_actor_id)
        VALUES (${actorId}, ${input.organizationId}, 'member', ${input.displayName}, ${input.by})`,
  );
  await tx.execute(
    sql`INSERT INTO members (id, organization_id, actor_id, email, idp_issuer, idp_subject, status, created_by_actor_id)
        VALUES (${memberId}, ${input.organizationId}, ${actorId}, ${input.email}, ${claims.issuer}, ${claims.subject}, ${input.status ?? "invited"}, ${input.by})`,
  );
  return { actorId, memberId };
}

/**
 * Grants Roles to a Member where no identical grant is in force, and re-projects the open Cases the
 * new grants reach when the Member is active. Answers each grant's row, and whether it was added;
 * running it again adds none. Every grant is written here: inviting, the operations, and the seed.
 */
export async function addGrants(
  tx: Tx,
  scope: Scope,
  memberId: string,
  grants: { roleId: string; projectId: string | null }[],
  /** When the re-routing runs: after the Undo window for a role change; now when absent. */
  options: { runAt?: Date } = {},
): Promise<{ id: string; added: boolean }[]> {
  const out: { id: string; added: boolean }[] = [];
  const added: { projectId: string | null }[] = [];
  for (const g of grants) {
    const inserted = await one<{ id: string }>(
      tx,
      // Stamped with the operation's clock, as the revoke's `revoked_at` is, so as-of reads compare one clock.
      sql`INSERT INTO role_grants (id, organization_id, member_id, role_id, project_id, created_by_actor_id, created_at)
          VALUES (${uuidv7()}, ${scope.organizationId}, ${memberId}, ${g.roleId}, ${g.projectId}, ${scope.actorId}, ${scope.now})
          ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (inserted) added.push(g);
    const same = sql`member_id = ${memberId} AND role_id = ${g.roleId}
      AND project_id IS NOT DISTINCT FROM ${g.projectId}::uuid AND revoked_at IS NULL`;
    const id =
      inserted?.id ??
      (await one<{ id: string }>(tx, sql`SELECT id FROM role_grants WHERE ${same}`))?.id;
    if (!id) throw new ServiceError("conflict", "That role grant changed. Try again.");
    out.push({ id, added: inserted !== undefined });
  }
  const member = await one<{ status: string }>(
    tx,
    sql`SELECT status FROM members WHERE id = ${memberId}`,
  );
  if (member?.status === "active") await reprojectForGrants(tx, scope, added, options);
  return out;
}
