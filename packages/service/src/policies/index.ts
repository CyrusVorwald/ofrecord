import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { invalid, notFound } from "../errors.ts";
import { decodeCursor, page, pageInput, toPage } from "../pagination.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";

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

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date");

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
const slug = z.string().regex(/^[a-z][a-z0-9_-]*$/);

const requireDefinitions = (ctx: OperationContext, projectId: string | null) =>
  ctx.require(
    projectId === null ? "org.definitions.manage" : "project.definitions.manage",
    projectId,
  );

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
  input: z.object({ project_id: z.string().nullable().optional(), ...pageInput }),
  output: page(PolicyRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The policies the caller can see.",
  async handler(ctx, input) {
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof PolicyRow>>(
      ctx.tx,
      sql`SELECT ${policyColumns} FROM policies
           WHERE (${input.project_id ?? null}::uuid IS NULL OR project_id IS NULL OR project_id = ${input.project_id ?? null}::uuid)
             AND (project_id IS NULL OR ${ctx.permissions.projectFilter("project.read")})
             AND (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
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
    if (policy.project_id) ctx.require("project.read", policy.project_id);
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
    project_id: z.string().nullable().optional(),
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
    requireDefinitions(ctx, projectId);
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO policies (id, organization_id, project_id, name, slug, citation, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${input.name}, ${input.slug}, ${input.citation ?? null}, ${ctx.actor.id})`,
    );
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
    requireDefinitions(ctx, policy.project_id);
    if (input.effective_until && input.effective_until <= input.effective_from) {
      throw invalid("The version must end after it starts.");
    }
    await ctx.tx.execute(sql`SELECT id FROM policies WHERE id = ${policy.id} FOR UPDATE`);
    const last = await one<{ n: number }>(
      ctx.tx,
      sql`SELECT COALESCE(MAX(version_number), 0)::int AS n FROM policy_versions WHERE policy_id = ${policy.id}`,
    );
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO policy_versions (id, organization_id, project_id, policy_id, version_number, text, effective_from, effective_until, source_url, saved_by_actor_id, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${policy.project_id}, ${policy.id}, ${(last?.n ?? 0) + 1}, ${input.text}, ${input.effective_from}::date, ${input.effective_until ?? null}::date, ${input.source_url ?? null}, ${ctx.actor.id}, ${ctx.actor.id})`,
    );
    await ctx.tx.execute(
      sql`UPDATE policies SET current_version_id = ${id} WHERE id = ${policy.id}`,
    );
    const version = await one<z.input<typeof PolicyVersionRow>>(
      ctx.tx,
      sql`SELECT ${policyVersionColumns} FROM policy_versions WHERE id = ${id}`,
    );
    return version as z.input<typeof PolicyVersionRow>;
  },
});

export const policyOperations = [listPolicies, getPolicy, createPolicy, savePolicyVersion];
