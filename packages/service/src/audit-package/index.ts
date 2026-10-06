import { uuidv7 } from "@ofrecord/db/ids";
import { formatInstant } from "@ofrecord/engine";
import { type AuditPackageRow, auditPackageFormats } from "@ofrecord/schemas";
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

const columns = sql`id, project_id, case_id, as_of, formats, status, failure_reason, file_id, package_hash, manifest_hash, generator_version, generated_at, created_by_actor_id AS generated_by_actor_id, created_at, updated_at`;

/** `json` always, since the other formats are rendered from it, in the order json, pdf, csv. */
function normalizeFormats(
  formats: readonly (typeof auditPackageFormats)[number][] | undefined,
): (typeof auditPackageFormats)[number][] {
  const asked = new Set(formats ?? auditPackageFormats);
  asked.add("json");
  return (["json", "pdf", "csv"] as const).filter((f) => asked.has(f));
}

const loadPackage = (ctx: OperationContext, id: string, projectId: string) =>
  one<z.input<typeof AuditPackageRow>>(
    ctx.tx,
    sql`SELECT ${columns} FROM audit_packages WHERE id = ${id} AND project_id = ${projectId}`,
  );

const generateAuditPackageOperation = implement(contracts.generateAuditPackage, {
  scope: "project",
  async handler(ctx, input) {
    const c = await one<{ id: string; started_at: Date }>(
      ctx.tx,
      sql`SELECT id, started_at FROM cases WHERE id = ${input.case_id} AND project_id = ${input.project_id}`,
    );
    if (!c) throw notFound("That case was not found.");
    const at = input.as_of ?? ctx.now;
    if (at.getTime() > ctx.now.getTime()) throw invalid("Choose a time no later than now.");
    if (at.getTime() < c.started_at.getTime())
      throw invalid(`Choose a time after the case started on ${formatInstant(c.started_at)}.`);
    const id = uuidv7();
    await generateAuditPackage.enqueue(ctx.tx, scopeOf(ctx), {
      audit_package_id: id,
    });
    return exactlyOne<z.input<typeof AuditPackageRow>>(
      ctx.tx,
      sql`INSERT INTO audit_packages (id, organization_id, project_id, case_id, as_of, formats, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${input.project_id}, ${c.id}, ${at}, ${textArray(normalizeFormats(input.formats))}, ${ctx.actor.id})
          RETURNING ${columns}`,
      "audit package",
    );
  },
});

const getAuditPackage = implement(contracts.getAuditPackage, {
  scope: "project",
  async handler(ctx, input) {
    const row = await loadPackage(ctx, input.audit_package_id, input.project_id);
    if (!row) throw notFound("That audit package was not found.");
    if (!row.file_id) {
      return { ...row, file: null, download_url: null, download_url_expires_at: null };
    }
    const signed = await signedFile(ctx, row.file_id);
    if (!signed) throw notFound("That audit package was not found.");
    return {
      ...row,
      file: signed.file,
      download_url: signed.url,
      download_url_expires_at: signed.expiresAt.toISOString(),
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
  getAuditPackage,
  listAuditPackages,
];
