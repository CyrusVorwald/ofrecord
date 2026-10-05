import type { PdfRendererPort } from "@ofrecord/ports";
import type { AuditBundle, AuditManifest, AuditPackageFormat } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { storeFile } from "../documents/files.ts";
import { emitEvents } from "../events.ts";
import { sha256Hex } from "../hash.ts";
import { defineJobKind } from "../jobs/define.ts";
import type { WorkerView } from "../jobs/worker.ts";
import { ERROR_IN_AUDIT_LOG } from "../notifications/templates.ts";
import { holds } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { buildBundle } from "./bundle.ts";
import { canonicalJson } from "./canonical.ts";
import { bundleCsvFiles } from "./csv.ts";
import {
  packageFooterHtml,
  packageHeaderHtml,
  renderPackageHtml,
  timelineSentences,
} from "./html.ts";
import {
  AUDIT_PACKAGE_GENERATOR_VERSION,
  buildManifest,
  packageFileName,
  packageFiles,
  zipEntries,
} from "./manifest.ts";
import { writeZip } from "./zip.ts";

/**
 * Generating an Audit package is a job in the worker (docs/audit-package.md; ADR 0004): it reads the
 * bundle under a share lock and commits, writes `package.json`, the CSVs, and the HTML the PDF is
 * rendered from, renders the PDF, writes the manifest and the ZIP, then stores the ZIP as a File and
 * marks the request ready with its hashes, once. The requester must still hold the permission when
 * it runs. The row's `package_hash` is the SHA-256 of `package.json`, as the manifest, the cover,
 * and every footer print it; the ZIP's own hash is its File's `sha256`.
 */
export const AUDIT_PACKAGE_JOB = "generate-audit-package";
export const auditPackageJobKey = (id: string) => `audit-package:${id}`;

/** What a failed package says to the requester; the error stays in the audit log. */
export const AUDIT_PACKAGE_FAILED_REASON = `The package could not be generated. ${ERROR_IN_AUDIT_LOG}`;
export const AUDIT_PACKAGE_REVOKED_REASON =
  "The person who asked for this package may no longer generate one.";

/** The page size every Audit package PDF uses. */
export const PDF_FORMAT = "Letter" as const;

export interface AssembledPackage {
  packageJson: string;
  csv: Record<string, string>;
  html: string | null;
  pdf: Uint8Array | null;
  manifest: AuditManifest;
  manifestJson: string;
  zip: Uint8Array;
}

/**
 * The files of a package from its bundle, in their fixed order. The bundle and the formats decide
 * `package.json`, the CSVs, and the HTML; the instant and the requester's name decide the manifest
 * and the cover's generation line; the ZIP carries the instant as every entry's time.
 */
export async function assemblePackage(input: {
  bundle: AuditBundle;
  formats: readonly AuditPackageFormat[];
  generatedAt: Date;
  generatedBy: { actor_id: string; display_name: string };
  pdfRenderer: PdfRendererPort;
}): Promise<AssembledPackage> {
  const { bundle } = input;
  const packageJson = canonicalJson(bundle);
  const packageHash = sha256Hex(packageJson);
  const sentences = timelineSentences(bundle);
  const csv = input.formats.includes("csv") ? bundleCsvFiles(bundle, sentences) : {};
  const before = packageFiles({ packageJson, pdf: null, csv });
  let html: string | null = null;
  let pdf: Uint8Array | null = null;
  if (input.formats.includes("pdf")) {
    html = renderPackageHtml(bundle, {
      generatedAt: input.generatedAt.toISOString(),
      generatedBy: input.generatedBy.display_name,
      packageHash,
      files: before.map((f) => ({
        path: f.path,
        sha256: sha256Hex(f.data),
        size_bytes: f.data.byteLength,
      })),
    });
    pdf = await input.pdfRenderer.render(html, {
      format: PDF_FORMAT,
      headerHtml: packageHeaderHtml(bundle),
      footerHtml: packageFooterHtml(packageHash),
    });
  }
  const files = packageFiles({ packageJson, pdf, csv });
  const manifest = buildManifest({
    caseIds: bundle.filter.case_ids,
    asOf: bundle.as_of,
    formats: [...input.formats],
    generatedAt: input.generatedAt.toISOString(),
    generatedBy: input.generatedBy,
    packageHash,
    files,
  });
  const entries = zipEntries(manifest, files);
  const manifestJson = new TextDecoder().decode(entries[0]?.data);
  const zip = writeZip(entries, { modifiedAt: input.generatedAt });
  return { packageJson, csv, html, pdf, manifest, manifestJson, zip };
}

interface PackageRow {
  id: string;
  project_id: string;
  case_id: string;
  as_of: Date;
  formats: AuditPackageFormat[];
  status: string;
  generated_by_actor_id: string;
}

const loadForUpdate = (ctx: OperationContext, id: string) =>
  one<PackageRow>(
    ctx.tx,
    sql`SELECT id, project_id, case_id, as_of, formats, status, created_by_actor_id AS generated_by_actor_id FROM audit_packages WHERE id = ${id} FOR UPDATE`,
  );

/** Fails a package still queued and announces it, as the ready package is announced. */
async function markFailed(ctx: OperationContext, id: string, reason: string): Promise<void> {
  const [failed] = await rows<{ project_id: string; case_id: string }>(
    ctx.tx,
    sql`UPDATE audit_packages SET status = 'failed', failure_reason = ${reason} WHERE id = ${id} AND status = 'queued'
        RETURNING project_id, case_id`,
  );
  if (!failed) return;
  await emitEvents(ctx.tx, scopeOf(ctx), [
    {
      type: "audit_package.failed",
      subjectId: id,
      projectId: failed.project_id,
      caseId: failed.case_id,
      payload: { audit_package_id: id, case_id: failed.case_id, failure_reason: reason },
    },
  ]);
}

/**
 * The job in three parts, so no lock is held while the PDF renders. The first transaction locks the
 * request, checks it is still queued and the requester may still generate it, and reads the bundle
 * under share locks on the Record, the Case, and its Documents; committing releases them. The files are written
 * and the PDF rendered outside any transaction. The second transaction locks the request again,
 * checks it is still queued, stores the ZIP (removed again if the transaction rolls back), records
 * the File, marks the request ready, and writes the audit event and the event.
 */
export async function generateAuditPackageJob(
  worker: Pick<WorkerView, "transaction">,
  id: string,
): Promise<void> {
  const read = await worker.transaction(async (ctx) => {
    const row = await loadForUpdate(ctx, id);
    if (row?.status !== "queued") return null;
    // The job reads as the System Actor, so the requester's own right to the package is checked here.
    const permitted = await holds(
      ctx.tx,
      row.generated_by_actor_id,
      "project.audit_package.generate",
      row.project_id,
    );
    if (!permitted) {
      await markFailed(ctx, row.id, AUDIT_PACKAGE_REVOKED_REASON);
      return null;
    }
    const actor = await one<{ display_name: string }>(
      ctx.tx,
      sql`SELECT display_name FROM actors WHERE id = ${row.generated_by_actor_id}`,
    );
    const bundle = await buildBundle(ctx.tx, {
      caseId: row.case_id,
      projectId: row.project_id,
      asOf: row.as_of,
    });
    return {
      row,
      bundle,
      requesterName: actor?.display_name ?? "Someone",
      now: ctx.now,
      pdfRenderer: ctx.ports.pdfRenderer,
    };
  });
  if (!read) return;

  const { row, bundle } = read;
  const assembled = await assemblePackage({
    bundle,
    formats: row.formats,
    generatedAt: read.now,
    generatedBy: { actor_id: row.generated_by_actor_id, display_name: read.requesterName },
    pdfRenderer: read.pdfRenderer,
  });
  const manifestHash = sha256Hex(assembled.manifestJson);
  const packageHash = assembled.manifest.package_hash;
  const caseNumber = bundle.cases[0]?.number ?? 0;

  await worker.transaction(async (ctx) => {
    const again = await loadForUpdate(ctx, id);
    // Another run finished it while this one rendered.
    if (again?.status !== "queued") return;
    // The same package generated again is the same bytes: its File is reused, nothing stored twice.
    const stored = await storeFile(ctx, assembled.zip, {
      contentType: "application/zip",
      originalName: packageFileName(caseNumber, row.as_of),
    });
    await ctx.tx.execute(
      sql`UPDATE audit_packages SET status = 'ready', file_id = ${stored.id}, package_hash = ${packageHash}, manifest_hash = ${manifestHash},
            generator_version = ${AUDIT_PACKAGE_GENERATOR_VERSION}, generated_at = ${read.now}
           WHERE id = ${row.id}`,
    );
    const detail = {
      audit_package_id: row.id,
      case_id: row.case_id,
      as_of: row.as_of.toISOString(),
      formats: row.formats,
      file_id: stored.id,
      file_sha256: stored.sha256,
      package_hash: packageHash,
      manifest_hash: manifestHash,
    };
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "audit_package.generated",
      actorId: row.generated_by_actor_id,
      channel: "system",
      subjectKind: "audit_package",
      subjectId: row.id,
      detail,
    });
    await emitEvents(ctx.tx, scopeOf(ctx), [
      {
        type: "audit_package.generated",
        subjectId: row.id,
        projectId: row.project_id,
        caseId: row.case_id,
        payload: detail,
      },
    ]);
  });
}

export const generateAuditPackage = defineJobKind({
  name: AUDIT_PACKAGE_JOB,
  payload: z.object({ audit_package_id: z.string() }),
  key: (p) => auditPackageJobKey(p.audit_package_id),
  maxAttempts: 3,
  /**
   * Long enough for the slowest render the renderer allows: renders in one process take turns, and
   * a render waits at most its own time limit for its turn before it fails (adapters/chromium), so
   * one render ends within the wait, the launch, the render, and the close: 60 + 30 + 60 + 5
   * seconds at the defaults, well inside the lease however many packages queue.
   */
  leaseSeconds: 300,
  async perform(job, worker) {
    await generateAuditPackageJob(worker, job.payload.audit_package_id);
  },
  /** A package that ran out of attempts is failed with a plain reason, so it never stays queued. */
  async onFailed(ctx, job) {
    await markFailed(ctx, job.payload.audit_package_id, AUDIT_PACKAGE_FAILED_REASON);
  },
  /** Raised to the requester by notice, never as a Requirement on the Case. */
  async failure(ctx, job) {
    const row = await one<{ generated_by_actor_id: string; project_id: string; number: number }>(
      ctx.tx,
      sql`SELECT p.created_by_actor_id AS generated_by_actor_id, p.project_id, c.number FROM audit_packages p JOIN cases c ON c.id = p.case_id
           WHERE p.id = ${job.payload.audit_package_id}`,
    );
    if (!row) return null;
    return {
      title: `Audit package failed: Case ${row.number}`,
      what: `generate the audit package for Case ${row.number}`,
      ownerActorId: row.generated_by_actor_id,
      projectId: row.project_id,
    };
  },
});
