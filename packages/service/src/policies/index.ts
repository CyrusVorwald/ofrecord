import { uuidv7 } from "@ofrecord/db/ids";
import { byCodeUnit } from "@ofrecord/engine";
import type { PolicyRow, PolicyVersionRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/policies";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { notFound, slugTaken } from "../errors.ts";
import { definitionChanged } from "../events.ts";
import { idPage } from "../pagination.ts";
import { mayDefine } from "../projects.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { exactlyOne, one, rows, type Tx } from "../session/index.ts";
import { orgOrProject } from "../sql.ts";
import type { Template } from "../templates/index.ts";
import { clearVersionDraft } from "../unsent/index.ts";
import { refuseStaleBase } from "../versions.ts";
import { policyVersionColumns } from "./cited.ts";

/** Policies (docs/api-surface.md): versioned governing texts with the dates each was in force. */
const policyColumns = sql`id, project_id, name, slug, citation, current_version_id, archived_at, created_at, updated_at`;

async function loadPolicy(tx: Tx, id: string) {
  const policy = await one<z.input<typeof PolicyRow>>(
    tx,
    sql`SELECT ${policyColumns} FROM policies WHERE id = ${id}`,
  );
  if (!policy) throw notFound("That policy was not found.");
  return policy;
}

const listPolicies = implement(contracts.listPolicies, {
  scope: "handler",
  handler: (ctx, input) =>
    idPage<z.input<typeof PolicyRow>>(
      ctx.tx,
      input,
      contracts.listPolicies.name,
      sql`${policyColumns} FROM policies`,
      orgOrProject(input.project_id, ctx),
    ),
});

const getPolicy = implement(contracts.getPolicy, {
  scope: "handler",
  async handler(ctx, input) {
    const policy = await loadPolicy(ctx.tx, input.policy_id);
    ctx.permissions.requireOn(policy.project_id, "read");
    const versions = await rows<z.input<typeof PolicyVersionRow>>(
      ctx.tx,
      sql`SELECT ${policyVersionColumns} FROM policy_versions v WHERE v.policy_id = ${policy.id} ORDER BY v.version_number`,
    );
    const asOf = input.as_of;
    const version = asOf
      ? (versions
          .filter(
            (v) =>
              v.effective_from <= asOf && (v.effective_until === null || v.effective_until > asOf),
          )
          .sort(
            (a, b) =>
              byCodeUnit(b.effective_from, a.effective_from) || b.version_number - a.version_number,
          )[0] ?? null)
      : (versions.find((v) => v.id === policy.current_version_id) ?? null);
    return { policy, version, versions };
  },
});

const createPolicy = implement(contracts.createPolicy, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = input.project_id ?? null;
    ctx.permissions.requireOn(projectId, "definitions");
    const id = await insertPolicy(ctx, { projectId, ...input });
    return loadPolicy(ctx.tx, id);
  },
});

const savePolicyVersion = implement(contracts.savePolicyVersion, {
  scope: "handler",
  async handler(ctx, input) {
    const policy = await loadPolicy(ctx.tx, input.policy_id);
    await mayDefine(ctx, policy.project_id);
    const id = await insertPolicyVersion(ctx, policy, input);
    // The saver's draft of this version is saved, so it is no longer kept (AU-11).
    await clearVersionDraft(ctx, { policy_id: policy.id });
    return exactlyOne<z.input<typeof PolicyVersionRow>>(
      ctx.tx,
      sql`SELECT ${policyVersionColumns} FROM policy_versions v WHERE v.id = ${id}`,
      "policy version",
    );
  },
});

async function insertPolicy(
  ctx: OperationContext,
  input: { projectId: string | null; name: string; slug: string; citation?: string | undefined },
): Promise<string> {
  const inserted = await one<{ id: string }>(
    ctx.tx,
    sql`INSERT INTO policies (id, organization_id, project_id, name, slug, citation, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.projectId}, ${input.name}, ${input.slug}, ${input.citation ?? null}, ${ctx.actor.id})
        ON CONFLICT DO NOTHING RETURNING id`,
  );
  if (!inserted) throw slugTaken("policy", input.slug, input.projectId);
  definitionChanged(ctx, "policy", inserted.id, input.projectId);
  return inserted.id;
}

/** Saves the next version of a Policy and makes it current; answers its id. */
async function insertPolicyVersion(
  ctx: OperationContext,
  policy: { id: string; project_id: string | null; name: string },
  input: {
    text: string;
    effective_from: string;
    effective_until?: string | null | undefined;
    source_url?: string | undefined;
    base_version_id?: string | null | undefined;
  },
): Promise<string> {
  const parent = { table: sql`policies`, id: policy.id, name: policy.name };
  // Named, the latest version when the editor opened: one saved since refuses this (AUT-X3).
  const { next: versionNumber } = await refuseStaleBase(
    ctx.tx,
    parent,
    { table: sql`policy_versions`, parentColumn: sql`policy_id` },
    input.base_version_id,
    { code: "policy-changed", missing: "That policy version was not found." },
  );
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO policy_versions (id, organization_id, project_id, policy_id, version_number, text, effective_from, effective_until, source_url, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${policy.project_id}, ${policy.id}, ${versionNumber}, ${input.text}, ${input.effective_from}::date, ${input.effective_until ?? null}::date, ${input.source_url ?? null}, ${ctx.actor.id})`,
  );
  await ctx.tx.execute(sql`UPDATE policies SET current_version_id = ${id} WHERE id = ${policy.id}`);
  definitionChanged(ctx, "policy", policy.id, policy.project_id, versionNumber);
  return id;
}

/**
 * The Organization-level Policy with a slug, created with its first version when there is none;
 * an existing Policy keeps its versions. Answers its id.
 */
export async function ensurePolicy(
  ctx: OperationContext,
  input: Template["policies"][number],
): Promise<string> {
  const existing = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT id FROM policies WHERE slug = ${input.slug} AND project_id IS NULL`,
  );
  if (existing) return existing.id;
  const id = await insertPolicy(ctx, { projectId: null, ...input });
  await insertPolicyVersion(
    ctx,
    { id, project_id: null, name: input.name },
    {
      text: input.text,
      effective_from: input.effectiveFrom,
    },
  );
  return id;
}

export const policyOperations = [listPolicies, getPolicy, createPolicy, savePolicyVersion];
