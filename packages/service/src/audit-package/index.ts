import { uuidv7 } from "@ofrecord/db/ids";
import { asOfBeforeStart } from "@ofrecord/engine";
import {
  type AuditFilterTerm,
  type AuditPackageFormat,
  type AuditPackageRow,
  auditPackageFormats,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { signedFile } from "../documents/files.ts";
import { invalid, notFound } from "../errors.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { generateAuditPackage } from "./job.ts";
import { type PackageCase, packageCases } from "./selection.ts";

const columns = sql`id, project_id, case_id, as_of, formats, include_file_content, status, failure_reason, file_id, package_hash, manifest_hash, signing_key_id, timestamped_at, timestamp_authority, generator_version, generated_at, created_by_actor_id AS generated_by_actor_id, created_at, updated_at`;

/** `json` always, since the other formats are rendered from it, in the order json, pdf, csv. */
function normalizeFormats(
  formats: readonly AuditPackageFormat[] | undefined,
): AuditPackageFormat[] {
  const asked = new Set(formats ?? auditPackageFormats);
  asked.add("json");
  return (["json", "pdf", "csv"] as const).filter((f) => asked.has(f));
}

const loadPackage = (ctx: OperationContext, id: string, projectId: string) =>
  one<z.input<typeof AuditPackageRow>>(
    ctx.tx,
    sql`SELECT ${columns} FROM audit_packages WHERE id = ${id} AND project_id = ${projectId}`,
  );

/**
 * Records a request for a package of `cases`, in id order, and queues its job: `as_of` no later
 * than now and no earlier than any of them started. One Case is that Case's package; several are
 * named by `audit_package_cases`, each at its position, with the filter that chose them.
 */
export async function requestPackage(
  ctx: OperationContext,
  input: Pick<
    z.infer<typeof contracts.generateAuditPackage.input>,
    "project_id" | "as_of" | "formats" | "include_file_content"
  >,
  cases: PackageCase[],
  terms: AuditFilterTerm[] | null,
  /** The organization export the package is made for, which it tells once it settles. */
  exportId: string | null = null,
) {
  const at = input.as_of ?? ctx.now;
  if (at.getTime() > ctx.now.getTime()) throw invalid("Choose a time no later than now.");
  const several = cases.length > 1;
  const early = cases.find((c) => at.getTime() < c.started_at.getTime());
  if (early) throw invalid(asOfBeforeStart(early.started_at, several ? early.number : undefined));
  const id = uuidv7();
  await generateAuditPackage.enqueue(ctx.tx, scopeOf(ctx), { audit_package_id: id });
  const row = await exactlyOne<z.input<typeof AuditPackageRow>>(
    ctx.tx,
    // Made now: the instant a filter chose its Cases at, which the package prints.
    sql`INSERT INTO audit_packages (id, organization_id, project_id, case_id, case_filter, as_of, formats, include_file_content, export_id, created_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.project_id}, ${several ? null : (cases[0]?.id ?? null)},
                ${terms ? JSON.stringify(terms) : null}::jsonb, ${at}, ${textArray(normalizeFormats(input.formats))}, ${input.include_file_content ?? true}, ${exportId}, ${ctx.now}, ${ctx.actor.id})
        RETURNING ${columns}`,
    "audit package",
  );
  for (const [position, c] of (several ? cases : []).entries()) {
    await ctx.tx.execute(
      sql`INSERT INTO audit_package_cases (id, organization_id, project_id, audit_package_id, case_id, position, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${id}, ${c.id}, ${position}, ${ctx.actor.id})`,
    );
  }
  return row;
}

const generateAuditPackageOperation = implement(contracts.generateAuditPackage, {
  scope: "project",
  async handler(ctx, input) {
    const c = await one<PackageCase>(
      ctx.tx,
      sql`SELECT id, number, started_at FROM cases WHERE id = ${input.case_id} AND project_id = ${input.project_id}`,
    );
    if (!c) throw notFound("That case was not found.");
    return requestPackage(ctx, input, [c], null);
  },
});

const generateCasesAuditPackage = implement(contracts.generateCasesAuditPackage, {
  scope: "project",
  async handler(ctx, input) {
    const { cases, terms } = await packageCases(ctx, input);
    return requestPackage(ctx, input, cases, terms);
  },
});

/** A package's last archive timestamp and its newest renewed copy, with a link (renewal.ts). */
async function archiveOf(ctx: OperationContext, auditPackageId: string) {
  const last = await one<{
    sequence: number;
    file_id: string | null;
    timestamped_at: Date;
    valid_until: Date;
  }>(
    ctx.tx,
    sql`SELECT sequence, file_id, timestamped_at, valid_until FROM audit_package_renewals
         WHERE audit_package_id = ${auditPackageId} ORDER BY sequence DESC LIMIT 1`,
  );
  if (!last) return null;
  const copy = last.file_id ? await signedFile(ctx, last.file_id) : null;
  return {
    timestamped_at: last.timestamped_at.toISOString(),
    valid_until: last.valid_until.toISOString(),
    renewals: last.sequence,
    file: copy?.file ?? null,
    download_url: copy?.url ?? null,
    download_url_expires_at: copy?.expiresAt.toISOString() ?? null,
  };
}

const getAuditPackage = implement(contracts.getAuditPackage, {
  scope: "project",
  async handler(ctx, input) {
    const row = await loadPackage(ctx, input.audit_package_id, input.project_id);
    if (!row) throw notFound("That audit package was not found.");
    if (!row.file_id) {
      return {
        ...row,
        file: null,
        download_url: null,
        download_url_expires_at: null,
        archive: null,
      };
    }
    const signed = await signedFile(ctx, row.file_id);
    if (!signed) throw notFound("That audit package was not found.");
    return {
      ...row,
      file: signed.file,
      download_url: signed.url,
      download_url_expires_at: signed.expiresAt.toISOString(),
      archive: await archiveOf(ctx, row.id),
    };
  },
});

const listAuditPackages = implement(contracts.listAuditPackages, {
  scope: "project",
  async handler(ctx, input) {
    const { direction } = input;
    return pagedRowsBy<z.input<typeof AuditPackageRow>>(
      ctx.tx,
      input,
      {
        name: `${contracts.listAuditPackages.name}:${direction}`,
        direction,
        keys: [idKey(sql`id`)],
      },
      (p) => sql`SELECT ${columns} FROM audit_packages
           WHERE project_id = ${input.project_id}
             AND (${input.case_id ?? null}::uuid IS NULL OR case_id = ${input.case_id ?? null}::uuid)
             AND ${p.after} ${p.tail}`,
    );
  },
});

export const auditPackageOperations = [
  generateAuditPackageOperation,
  generateCasesAuditPackage,
  getAuditPackage,
  listAuditPackages,
];
