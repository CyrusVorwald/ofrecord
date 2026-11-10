import { uuidv7 } from "@ofrecord/db/ids";
import { asOfBeforeStart } from "@ofrecord/engine";
import {
  type AuditPackageFormat,
  type AuditPackageRow,
  auditPackageFormats,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { MAX_PACKAGE_CASES } from "@ofrecord/schemas/contracts/audit";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { signedFile } from "../documents/files.ts";
import { caseNotFound, invalid, notFound } from "../errors.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { bulkColumn } from "./bulk.ts";
import { generateAuditPackage } from "./job.ts";
import { type PackageCase, type PackageFilter, packageCases } from "./selection.ts";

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
async function requestPackage(
  ctx: OperationContext,
  input: Pick<
    z.infer<typeof contracts.generateAuditPackage.input>,
    "project_id" | "as_of" | "formats" | "include_file_content"
  >,
  cases: PackageCase[],
  chosen: PackageFilter | null,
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
    sql`INSERT INTO audit_packages (id, organization_id, project_id, case_id, case_filter, case_filter_tree, as_of, formats, include_file_content, export_id, created_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${input.project_id}, ${several ? null : (cases[0]?.id ?? null)},
                ${chosen ? JSON.stringify(chosen.terms) : null}::jsonb, ${chosen?.tree ? JSON.stringify(chosen.tree) : null}::jsonb, ${at}, ${textArray(normalizeFormats(input.formats))}, ${input.include_file_content ?? true}, NULL, ${ctx.now}, ${ctx.actor.id})
        RETURNING ${columns}`,
    "audit package",
  );
  // One statement for up to 100 Cases, each at its place in the package's order (quality B-11).
  if (several)
    await ctx.tx.execute(
      sql`INSERT INTO audit_package_cases (id, organization_id, project_id, audit_package_id, case_id, position, created_by_actor_id)
          SELECT c.id_made, ${ctx.session.organizationId}, ${input.project_id}, ${id}, c.case_id, c.k - 1, ${ctx.actor.id}
            FROM unnest(${uuidArray(cases.map(() => uuidv7()))}, ${uuidArray(cases.map((c) => c.id))})
                 WITH ORDINALITY AS c(id_made, case_id, k)`,
    );
  return row;
}

/**
 * Records a package of every 100 of a Project's cases, in number order, for an organization
 * export, and queues their jobs (runtime audit R2-10): a fixed number of statements however many
 * cases, and no case id read into the process. A chunk of one case is that case's package, as
 * `requestPackage` makes it. The Project's row is held FOR SHARE first, so no case starts in it
 * between the count and the inserts. Answers how many packages it recorded.
 */
export async function requestProjectPackages(
  ctx: OperationContext,
  input: { projectId: string; includeFileContent: boolean; exportId: string },
): Promise<number> {
  // The lock first, in its own statement: a count in the statement that waited for it would keep
  // that statement's first snapshot, so a case that start committed meanwhile would be missed
  // here and then numbered below, in no package.
  await exactlyOne(
    ctx.tx,
    sql`SELECT 1 FROM projects WHERE id = ${input.projectId} FOR SHARE`,
    "project",
  );
  const counted = await exactlyOne<{ n: number }>(
    ctx.tx,
    sql`SELECT count(*)::int AS n FROM cases WHERE project_id = ${input.projectId}`,
    "count",
  );
  const n = counted.n;
  if (n === 0) return 0;
  const packages = Array.from({ length: Math.ceil(n / MAX_PACKAGE_CASES) }, () => uuidv7());
  // Only the last chunk can hold one case.
  const lastAlone = n % MAX_PACKAGE_CASES === 1;
  const numbered = sql`SELECT id, row_number() OVER (ORDER BY number) - 1 AS at
                         FROM cases WHERE project_id = ${input.projectId}`;
  await ctx.tx.execute(
    sql`INSERT INTO audit_packages (id, organization_id, project_id, case_id, case_filter, as_of, formats, include_file_content, export_id, created_at, created_by_actor_id)
        SELECT p.id, ${ctx.session.organizationId}, ${input.projectId},
               CASE WHEN ${lastAlone} AND p.k = ${packages.length}
                    THEN (SELECT id FROM cases WHERE project_id = ${input.projectId} ORDER BY number DESC LIMIT 1) END,
               NULL, ${ctx.now}, ${textArray(normalizeFormats(undefined))}, ${input.includeFileContent}, ${input.exportId},
               ${ctx.now}, ${ctx.actor.id}
          FROM unnest(${uuidArray(packages)}) WITH ORDINALITY AS p(id, k)`,
  );
  await ctx.tx.execute(
    sql`INSERT INTO audit_package_cases (id, organization_id, project_id, audit_package_id, case_id, position, created_by_actor_id)
        SELECT ids.id, ${ctx.session.organizationId}, ${input.projectId},
               (${uuidArray(packages)})[c.at / ${MAX_PACKAGE_CASES} + 1], c.id, c.at % ${MAX_PACKAGE_CASES}, ${ctx.actor.id}
          FROM (${numbered}) c
          JOIN unnest(${uuidArray(Array.from({ length: n }, () => uuidv7()))}) WITH ORDINALITY AS ids(id, k) ON ids.k = c.at + 1
         WHERE NOT (${lastAlone} AND c.at = ${n - 1})`,
  );
  await generateAuditPackage.enqueueAll(
    ctx.tx,
    scopeOf(ctx),
    packages.map((id) => ({ audit_package_id: id })),
  );
  return packages.length;
}

const generateAuditPackageOperation = implement(contracts.generateAuditPackage, {
  scope: "project",
  async handler(ctx, input) {
    const c = await one<PackageCase>(
      ctx.tx,
      sql`SELECT id, number, started_at FROM cases WHERE id = ${input.case_id} AND project_id = ${input.project_id}`,
    );
    if (!c) throw caseNotFound();
    return requestPackage(ctx, input, [c], null);
  },
});

const generateCasesAuditPackage = implement(contracts.generateCasesAuditPackage, {
  scope: "project",
  async handler(ctx, input) {
    // A package of a list, by filter or of several cases, is a bulk export, which the role must
    // allow too (coordinator for the owner, 28 October; review S1); one case's is the auditor's
    // alone. The package keeps its filter, so its build and read check it again (`isBulk`).
    if (input.filter !== undefined || (input.case_ids?.length ?? 0) > 1)
      ctx.permissions.require("project.export", input.project_id);
    const { cases, chosen } = await packageCases(ctx, input);
    return requestPackage(ctx, input, cases, chosen);
  },
});

/** A package's last archive timestamp and its newest renewed copy, with a link (renewal.ts). */
async function archiveOf(ctx: OperationContext, auditPackageId: string) {
  const last = await one<{
    sequence: number;
    file_id: string;
    timestamped_at: Date;
    valid_until: Date;
  }>(
    ctx.tx,
    sql`SELECT sequence, file_id, timestamped_at, valid_until FROM audit_package_renewals
         WHERE audit_package_id = ${auditPackageId} ORDER BY sequence DESC LIMIT 1`,
  );
  if (!last) return null;
  // 0 names the package's own PDF, which the package's download already carries: a copy is offered
  // only once renewed.
  const copy = last.sequence > 0 ? await signedFile(ctx, last.file_id) : null;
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
    // A bulk package leaves as a bulk export: read it so (review R2-8), a filter's of one case too.
    const bulk = await exactlyOne<{ bulk: boolean }>(
      ctx.tx,
      sql`SELECT ${bulkColumn} AS bulk FROM audit_packages WHERE id = ${row.id}`,
      "audit package",
    );
    if (bulk.bulk) ctx.permissions.require("project.export", input.project_id);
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
