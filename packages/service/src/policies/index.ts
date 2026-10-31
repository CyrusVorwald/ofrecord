import { uuidv7 } from "@ofrecord/db/ids";
import { normalize, refusals } from "@ofrecord/engine";
import type { PolicyRow, PolicyVersionRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/policies";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import {
  archiveDefinition,
  currentDefinitions,
  lockDefinitionRow,
  renameDefinition,
} from "../definitions/lifecycle.ts";
import { notFound, refused, slugTaken } from "../errors.ts";
import { definitionChanged } from "../events.ts";
import { idPage } from "../pagination.ts";
import { mayDefine } from "../projects.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { exactlyOne, one, rows, type Tx } from "../session/index.ts";
import { orgOrProject } from "../sql.ts";
import type { Template } from "../templates/index.ts";
import { clearVersionDraft } from "../unsent/index.ts";
import { refuseStaleBase, restoredFrom } from "../versions.ts";
import { policyVersionColumns } from "./cited.ts";

/** A version as the API answers it: with the version it was restored from (wave 7, AU-3), beside the audit package's columns. */
const versionColumns = sql`${policyVersionColumns}, v.restored_from_version_id, v.reason`;

/** Policies (docs/api-surface.md): versioned governing texts with the dates each was in force. */
const policyColumns = sql`id, project_id, name, slug, citation, current_version_id, archived_at, archived_by_actor_id, created_at, updated_at`;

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
      sql`SELECT ${versionColumns} FROM policy_versions v WHERE v.policy_id = ${policy.id} ORDER BY v.version_number`,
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
      sql`SELECT ${versionColumns} FROM policy_versions v WHERE v.id = ${id}`,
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
    restored_from_version_id?: string | undefined;
    reason?: string | undefined;
  },
): Promise<string> {
  const parent = { table: sql`policies`, id: policy.id, name: policy.name };
  const versions = { table: sql`policy_versions`, parentColumn: sql`policy_id` };
  const missing = "That policy version was not found.";
  const restored = input.restored_from_version_id;
  await restoredFrom(ctx.tx, policy.id, versions, restored, missing);
  // Named, the latest version when the editor opened: one saved since refuses this (AUT-X3).
  const { next: versionNumber } = await refuseStaleBase(
    ctx.tx,
    parent,
    versions,
    input.base_version_id,
    {
      code: "policy-changed",
      missing,
      archived: refusals.definitionArchived("policy", policy.name),
    },
  );
  const id = uuidv7();
  await ctx.tx.execute(
    sql`INSERT INTO policy_versions (id, organization_id, project_id, policy_id, version_number, text, effective_from, effective_until, source_url, restored_from_version_id, reason, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${policy.project_id}, ${policy.id}, ${versionNumber}, ${input.text}, ${input.effective_from}::date, ${input.effective_until ?? null}::date, ${input.source_url ?? null}, ${restored ?? null}, ${input.reason || null}, ${ctx.actor.id})`,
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

/** A policy as its lifecycle writes take it: one the caller may define in, its project open. */
async function definablePolicy(ctx: OperationContext, policyId: string) {
  const policy = await loadPolicy(ctx.tx, policyId);
  await mayDefine(ctx, policy.project_id);
  return policy;
}

/** The requirements that cite a policy now, by process: each of a current version, itself or by a rule table it reads. */
const citersOf = async (ctx: OperationContext, policy: z.input<typeof PolicyRow>) =>
  (await currentDefinitions(ctx, "policy", policy)).flatMap(({ name, definition }) => {
    const requirements = [...normalize(definition).requirements.values()]
      .filter((r) =>
        [...(r.cites ?? []), ...r.tables.flatMap((t) => t.cites ?? [])].includes(policy.slug),
      )
      .map((r) => r.name);
    return requirements.length ? [{ process: name, requirements }] : [];
  });

const renamePolicy = implement(contracts.renamePolicy, {
  scope: "handler",
  async handler(ctx, input) {
    const policy = await definablePolicy(ctx, input.policy_id);
    await renameDefinition(ctx, "policy", policy, input.name);
    return loadPolicy(ctx.tx, policy.id);
  },
});

const archivePolicy = implement(contracts.archivePolicy, {
  scope: "handler",
  async handler(ctx, input) {
    const policy = await definablePolicy(ctx, input.policy_id);
    await lockDefinitionRow(ctx, "policy", policy.id);
    const citing = await citersOf(ctx, policy);
    if (citing.length) throw refused(refusals.policyInUse(policy.name, citing));
    await archiveDefinition(ctx, "policy", policy, true);
    return loadPolicy(ctx.tx, policy.id);
  },
});

const restorePolicy = implement(contracts.restorePolicy, {
  scope: "handler",
  async handler(ctx, input) {
    const policy = await definablePolicy(ctx, input.policy_id);
    await archiveDefinition(ctx, "policy", policy, false);
    return loadPolicy(ctx.tx, policy.id);
  },
});

export const policyOperations = [
  listPolicies,
  getPolicy,
  createPolicy,
  savePolicyVersion,
  renamePolicy,
  archivePolicy,
  restorePolicy,
];
