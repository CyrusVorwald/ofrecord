import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { invalid, notFound } from "../errors.ts";
import { isoDate, nullableProject, slug } from "../inputs.ts";
import { page, pagedRows, pageInput } from "../pagination.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { exactlyOne, one, rows, type Tx } from "../session/index.ts";
import { nextVersionNumber, setCurrentVersion } from "../versions.ts";

/** Policies (docs/api-surface.md): versioned governing texts with the dates each was in force. */
export const PolicyRow = z.object({
  id: z.string(),
  project_id: z.string().nullable(),
  name: z.string(),
  slug: z.string(),
  citation: z.string().nullable(),
  current_version_id: z.string().nullable(),
  archived_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const PolicyVersionRow = z.object({
  id: z.string(),
  policy_id: z.string(),
  version_number: z.number(),
  text: z.string(),
  effective_from: isoDate,
  effective_until: isoDate.nullable(),
  source_url: z.string().nullable(),
  saved_by_actor_id: z.string(),
  created_at: z.string(),
});

const policyColumns = sql`id, project_id, name, slug, citation, current_version_id, archived_at, created_at, updated_at`;
/** Dates come back as text so no time zone touches them. */
export const policyVersionColumns = sql`id, policy_id, version_number, text, effective_from::text AS effective_from, effective_until::text AS effective_until, source_url, saved_by_actor_id, created_at`;

export async function loadPolicy(tx: Tx, id: string) {
  const policy = await one<z.input<typeof PolicyRow>>(
    tx,
    sql`SELECT ${policyColumns} FROM policies WHERE id = ${id}`,
  );
  if (!policy) throw notFound("That policy was not found.");
  return policy;
}

export const listPolicies = defineOperation({
  name: "list-policies",
  group: "policies",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/policies",
  input: z.object({ project_id: nullableProject, ...pageInput }),
  output: page(PolicyRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The policies the caller can see.",
  async handler(ctx, input) {
    return pagedRows<z.input<typeof PolicyRow>>(
      ctx.tx,
      input,
      sql`id`,
      (p) => sql`SELECT ${policyColumns} FROM policies
           WHERE (${input.project_id ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const getPolicy = defineOperation({
  name: "get-policy",
  group: "policies",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/policies/{policy_id}",
  input: z.object({ policy_id: z.string(), as_of: isoDate.optional() }),
  output: z.object({
    policy: PolicyRow,
    /** The version in force on the day, or the current one when no day is given. */
    version: PolicyVersionRow.nullable(),
    versions: z.array(PolicyVersionRow),
  }),
  permissions: ["project.read"],
  phase: 1,
  description: "One policy with the version in force on a day and every version it has had.",
  async handler(ctx, input) {
    const policy = await loadPolicy(ctx.tx, input.policy_id);
    ctx.permissions.requireOn(policy.project_id, "read");
    const versions = await rows<z.input<typeof PolicyVersionRow>>(
      ctx.tx,
      sql`SELECT ${policyVersionColumns} FROM policy_versions WHERE policy_id = ${policy.id} ORDER BY version_number`,
    );
    const version = input.as_of
      ? (versions
          .filter(
            (v) =>
              v.effective_from <= (input.as_of as string) &&
              (v.effective_until === null || v.effective_until > (input.as_of as string)),
          )
          .sort((a, b) => (a.effective_from < b.effective_from ? 1 : -1))[0] ?? null)
      : (versions.find((v) => v.id === policy.current_version_id) ?? null);
    return { policy, version, versions };
  },
});

export const createPolicy = defineOperation({
  name: "create-policy",
  group: "policies",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/policies",
  input: z.object({
    project_id: nullableProject,
    name: z.string().min(1),
    slug,
    citation: z.string().optional(),
  }),
  output: PolicyRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Create the policy {name}.",
  phase: 1,
  description: "Creates a policy; its text arrives with its first version.",
  async handler(ctx, input) {
    const projectId = input.project_id ?? null;
    ctx.permissions.requireOn(projectId, "definitions");
    const id = await insertPolicy(ctx, { projectId, ...input });
    return loadPolicy(ctx.tx, id);
  },
});

export const savePolicyVersion = defineOperation({
  name: "save-policy-version",
  group: "policies",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/policies/{policy_id}/versions",
  input: z.object({
    policy_id: z.string(),
    text: z.string().min(1),
    effective_from: isoDate,
    effective_until: isoDate.nullable().optional(),
    source_url: z.string().url().optional(),
  }),
  output: PolicyVersionRow,
  status: 201,
  permissions: ["project.definitions.manage"],
  confirmation: "Save a new version of the policy, in force from {effective_from}.",
  phase: 1,
  description: "Saves a new policy version with the dates it is in force and makes it current.",
  async handler(ctx, input) {
    const policy = await loadPolicy(ctx.tx, input.policy_id);
    ctx.permissions.requireOn(policy.project_id, "definitions");
    if (input.effective_until && input.effective_until <= input.effective_from) {
      throw invalid("The version must end after it starts.");
    }
    const id = await insertPolicyVersion(ctx, policy, input);
    return exactlyOne<z.input<typeof PolicyVersionRow>>(
      ctx.tx,
      sql`SELECT ${policyVersionColumns} FROM policy_versions WHERE id = ${id}`,
      "policy version",
    );
  },
});

async function insertPolicy(
  ctx: OperationContext,
  input: { projectId: string | null; name: string; slug: string; citation?: string | undefined },
): Promise<string> {
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO policies (id, organization_id, project_id, name, slug, citation, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.projectId}, ${input.name}, ${input.slug}, ${input.citation ?? null}, ${ctx.actor.id})`,
  );
  return id;
}

/** Saves the next version of a Policy and makes it current; answers its id. */
async function insertPolicyVersion(
  ctx: OperationContext,
  policy: { id: string; project_id: string | null },
  input: {
    text: string;
    effective_from: string;
    effective_until?: string | null | undefined;
    source_url?: string | undefined;
  },
): Promise<string> {
  const parent = { table: sql`policies`, id: policy.id };
  const versionNumber = await nextVersionNumber(ctx.tx, parent, {
    table: sql`policy_versions`,
    parentColumn: sql`policy_id`,
  });
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO policy_versions (id, organization_id, project_id, policy_id, version_number, text, effective_from, effective_until, source_url, saved_by_actor_id, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${policy.project_id}, ${policy.id}, ${versionNumber}, ${input.text}, ${input.effective_from}::date, ${input.effective_until ?? null}::date, ${input.source_url ?? null}, ${ctx.actor.id}, ${ctx.actor.id})`,
  );
  await setCurrentVersion(ctx.tx, parent, id);
  return id;
}

/**
 * The Organization-level Policy with a slug, created with its first version when there is none;
 * an existing Policy keeps its versions. Answers its id.
 */
export async function ensurePolicy(
  ctx: OperationContext,
  input: { slug: string; name: string; citation?: string; text: string; effectiveFrom: string },
): Promise<string> {
  const existing = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM policies WHERE slug = ${input.slug} AND project_id IS NULL`,
  );
  if (existing) return existing.id;
  const id = await insertPolicy(ctx, { projectId: null, ...input });
  await insertPolicyVersion(
    ctx,
    { id, project_id: null },
    {
      text: input.text,
      effective_from: input.effectiveFrom,
    },
  );
  return id;
}

export const policyOperations = [listPolicies, getPolicy, createPolicy, savePolicyVersion];
