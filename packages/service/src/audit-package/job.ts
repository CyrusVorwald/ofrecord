import { canonical, caseLabel, count, jobFailure } from "@ofrecord/engine";
import { isPortError, type PdfRendererPort } from "@ofrecord/ports";
import type {
  AuditBundle,
  AuditFilterTerm,
  AuditFilterTree,
  AuditManifest,
  AuditPackageFormat,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { putReserved, putStreamed, storeReserved } from "../documents/stored.ts";
import { ASSEMBLE_EXPORT_JOB, assembleKey } from "../exports/names.ts";
import { sha256Bytes, sha256Hex } from "../hash.ts";
import { defineJobKind } from "../jobs/define.ts";
import type { WorkerView } from "../jobs/kind.ts";
import { enqueue } from "../jobs/queue.ts";
import { ERROR_IN_AUDIT_LOG } from "../notifications/templates.ts";
import { holds } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, rows } from "../session/index.ts";
import { integerArray, uuidArray } from "../sql.ts";
import { MAX_ZIP_BYTES, type ZipEntry, ZipTooLarge, type ZipWriter, zipWriter } from "../zip.ts";
import { isBulk } from "./bulk.ts";
import { buildBundle, packageBundle } from "./bundle.ts";
import { bundleCsvFiles } from "./csv.ts";
import { addCitedFiles, type PackageFile, planPackageFiles } from "./files.ts";
import {
  packageDocumentTitle,
  packageFooterHtml,
  packageHeaderHtml,
  renderPackageHtml,
  timelineSentences,
} from "./html.ts";
import { bundleIndex } from "./lookup.ts";
import {
  AUDIT_PACKAGE_GENERATOR_VERSION,
  buildManifest,
  listedFiles,
  packageFileName,
  packageFiles,
  zipEntries,
} from "./manifest.ts";
import { recordArchive } from "./renewal.ts";
import { type ArchiveStamp, type PackageSealer, packageSealer } from "./seal.ts";

/**
 * Generating an Audit package is a job in the worker (docs/audit-package.md; ADR 0004): it reads the
 * bundle under a share lock and commits, writes `package.json`, the CSVs, and the HTML the PDF is
 * rendered from, renders the PDF, writes the manifest and the ZIP, then stores the ZIP as a File and
 * marks the request ready with its hashes, once. The requester must still hold the permission when
 * it runs. The row's `package_hash` is the SHA-256 of `package.json`, as the manifest, the cover,
 * and every footer print it; the ZIP's own hash is its File's `sha256`.
 */
export const AUDIT_PACKAGE_JOB = "generate-audit-package";

/** What a failed package says to the requester; the error stays in the audit log. */
export const AUDIT_PACKAGE_FAILED_REASON = `The package could not be generated. ${ERROR_IN_AUDIT_LOG}`;
export const AUDIT_PACKAGE_REVOKED_REASON =
  "The person who asked for this package may no longer generate one.";
/** What a package of several cases says when its requester may no longer export (review R2-8). */
const AUDIT_PACKAGE_EXPORT_REVOKED_REASON =
  "The person who asked for this package may no longer export from this project.";
/** What a package past what a ZIP without ZIP64 holds says, failed at once (quality B-3). */
export const AUDIT_PACKAGE_TOO_LARGE_REASON =
  "The package's files pass 4 GiB. Ask for fewer cases, or leave the file contents out.";

/**
 * The most bytes one package's ZIP holds: what a ZIP without ZIP64 holds. In one object so a test
 * can lower it and see the package refused, rather than build 4 GiB.
 */
export const packageLimits = { bytes: MAX_ZIP_BYTES - 1 };

/** The page size every Audit package PDF uses. */
const PDF_FORMAT = "Letter" as const;

interface AssembledPackage {
  packageJson: string;
  csv: Record<string, string>;
  html: string | null;
  pdf: Uint8Array | null;
  manifest: AuditManifest;
  manifestJson: string;
  /** `manifest.sig`, when sealed. */
  signature: Uint8Array | null;
  /** The ZIP's entries in hand, in order: the manifest, its signature, and the files it lists. */
  entries: ZipEntry[];
  /** The cited files that follow them, streamed in from storage (`writePackageZip`). */
  cited: readonly PackageFile[];
  /** The archive timestamp the PDF ends with (B-LTA), which its renewals follow. */
  archive: ArchiveStamp | null;
}

/** The public check of a package hash on this deployment (apps/api/src/verify.ts). */
const checkAddress = (publicUrl: string): string => `${publicUrl.replace(/\/+$/, "")}/verify`;
/** Where this deployment publishes every key it has signed with. */
const keysAddress = (publicUrl: string): string => `${checkAddress(publicUrl)}/keys`;

/** The authority's timestamp of the package hash, and its response, when the sealer asks one. */
async function stampOf(sealer: PackageSealer | undefined, packageJson: string) {
  const stamp = sealer ? await sealer.stampPackage(sha256Bytes(packageJson)) : null;
  const timestamp =
    stamp && sealer?.timestampAuthority
      ? { authority: sealer.timestampAuthority, at: stamp.at.toISOString() }
      : null;
  return { timestamp, tsr: stamp?.response ?? null };
}

/** What the PDF and the manifest say of the seal: its key, where keys are published, and the time. */
const sealOf = (
  sealer: PackageSealer | undefined,
  timestamp: { authority: string; at: string } | null,
) => (sealer ? { keyId: sealer.key.id, keysAt: sealer.keysAt, timestamp } : null);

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
  /** The address of this deployment's public check of a package hash, which its steps name. */
  checkAt?: string | undefined;
  /**
   * The cited files as `planPackageFiles` planned them (whose bundle this is), listed by their File
   * rows; none when absent, as a package asked for without file content.
   */
  evidence?: { files: readonly PackageFile[]; include: boolean };
  /** Seals the PDF and signs the manifest; none leaves the package unsealed, as tests may. */
  sealer?: PackageSealer;
}): Promise<AssembledPackage> {
  const { bundle } = input;
  const packageJson = `${canonical(bundle, 2)}\n`;
  const packageHash = sha256Hex(packageJson);
  const index = bundleIndex(bundle);
  const sentences = timelineSentences(bundle, index);
  const csv = input.formats.includes("csv") ? bundleCsvFiles(bundle, sentences, index) : {};
  const cited = input.evidence?.files ?? [];
  const signingKeyPem = input.sealer?.publicKeyPem ?? null;
  // The authority's stamp of the package hash, before the PDF, which prints its time.
  const { timestamp, tsr } = await stampOf(input.sealer, packageJson);
  const seal = sealOf(input.sealer, timestamp);
  // The PDF lists the files made before it but the timestamp, which is signed anew each time, so
  // the same package prints the same; the manifest lists it.
  const before = packageFiles({ packageJson, pdf: null, csv, signingKeyPem });
  let html: string | null = null;
  let pdf: Uint8Array | null = null;
  let archive: ArchiveStamp | null = null;
  if (input.formats.includes("pdf")) {
    html = renderPackageHtml(bundle, {
      generatedAt: input.generatedAt.toISOString(),
      generatedBy: input.generatedBy.display_name,
      packageHash,
      files: listedFiles(before, cited),
      index,
      sentences,
      checkAt: input.checkAt ?? null,
      seal,
    });
    pdf = await input.pdfRenderer.render(html, {
      format: PDF_FORMAT,
      headerHtml: packageHeaderHtml(bundle),
      footerHtml: packageFooterHtml(packageHash),
    });
    if (input.sealer) {
      const sealed = await input.sealer.sealPdf(
        pdf,
        packageDocumentTitle(bundle),
        input.generatedAt,
      );
      pdf = sealed.pdf;
      archive = sealed.archive;
    }
  }
  const files = packageFiles({ packageJson, html, pdf, csv, signingKeyPem, tsr });
  const manifest = buildManifest({
    caseIds: bundle.filter.case_ids,
    asOf: bundle.as_of,
    formats: [...input.formats],
    generatedAt: input.generatedAt.toISOString(),
    generatedBy: input.generatedBy,
    packageHash,
    files: listedFiles(files, cited),
    includeFileContent: input.evidence?.include ?? false,
    signing: seal,
  });
  const manifestJson = `${canonical(manifest, 2)}\n`;
  const signature = input.sealer
    ? await input.sealer.signManifest(new TextEncoder().encode(manifestJson))
    : null;
  const entries = zipEntries(manifestJson, files, signature);
  return {
    packageJson,
    csv,
    html,
    pdf,
    manifest,
    manifestJson,
    signature,
    entries,
    cited,
    archive,
  };
}

/**
 * Writes a package's ZIP to `write` as it is made, every entry timed at `modifiedAt`: the entries in
 * hand, then the cited files, which `addCited` streams in (quality B-3). The same package gives the
 * same bytes.
 */
export async function writePackageZip(
  write: (chunk: Uint8Array) => Promise<void>,
  assembled: Pick<AssembledPackage, "entries" | "cited">,
  modifiedAt: Date,
  addCited: (zip: ZipWriter) => Promise<void> = async () => {
    if (assembled.cited.length) throw new Error("The package's cited files have no reader.");
  },
): Promise<void> {
  const zip = zipWriter(write, { modifiedAt });
  for (const entry of assembled.entries) await zip.add(entry);
  await addCited(zip);
  await zip.finish();
}

/**
 * Assembles and seals a package with the key in use, once more with the new one if the key was
 * retired while this package rendered: the key the sealer read is printed on the cover, so the
 * package is assembled again with its successor, at once, rather than failing a job attempt and
 * waiting out its backoff (wave 5 quality, N9). A second retirement in one package fails the
 * attempt as before.
 */
export async function assembleSealed(
  input: Omit<Parameters<typeof assemblePackage>[0], "sealer">,
  sealer: () => Promise<PackageSealer>,
): Promise<AssembledPackage> {
  try {
    return await assemblePackage({ ...input, sealer: await sealer() });
  } catch (error) {
    if (!isPortError(error, "retired_key")) throw error;
    return assemblePackage({ ...input, sealer: await sealer() });
  }
}

interface PackageRow {
  id: string;
  project_id: string;
  /** Null for a package of several Cases. */
  case_id: string | null;
  case_filter: AuditFilterTerm[] | null;
  /** The filter's tree with its sentence, when it gave one (quality B-10). */
  case_filter_tree: AuditFilterTree | null;
  /** When the package was asked for: the instant its filter chose its Cases at. */
  created_at: Date;
  as_of: Date;
  formats: AuditPackageFormat[];
  include_file_content: boolean;
  status: string;
  generated_by_actor_id: string;
  /** The organization export it was made for, told once it settles (wave 7, SET-X6). */
  export_id: string | null;
}

const loadForUpdate = (ctx: OperationContext, id: string) =>
  one<PackageRow>(
    ctx.tx,
    sql`SELECT id, project_id, case_id, case_filter, case_filter_tree, created_at, as_of, formats, include_file_content, status, created_by_actor_id AS generated_by_actor_id, export_id FROM audit_packages WHERE id = ${id} FOR UPDATE`,
  );

/**
 * Tells the organization export a package was made for that it settled, so the export assembles
 * once its last package is ready (wave 7, SET-X6).
 */
const tellExport = (ctx: OperationContext, exportId: string | null) =>
  exportId
    ? enqueue(ctx.tx, scopeOf(ctx), {
        kind: ASSEMBLE_EXPORT_JOB,
        payload: { export_id: exportId },
        key: assembleKey(exportId),
        keyMode: "waiting",
      })
    : Promise.resolve(null);

/** The Cases a package names, in its order: its one Case, or the rows of a package of several. */
async function casesOf(ctx: OperationContext, row: PackageRow): Promise<string[]> {
  if (row.case_id) return [row.case_id];
  const named = await rows<{ case_id: string }>(
    ctx.tx,
    sql`SELECT case_id FROM audit_package_cases WHERE audit_package_id = ${row.id} ORDER BY position`,
  );
  return named.map((n) => n.case_id);
}

/** Where each File's bytes are stored. */
async function storageKeys(ctx: OperationContext, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const found = await rows<{ id: string; storage_key: string }>(
    ctx.tx,
    sql`SELECT id, storage_key FROM files WHERE id = ANY(${uuidArray(ids)})`,
  );
  return new Map(found.map((f) => [f.id, f.storage_key]));
}

/** Fails a package still queued and announces it, as the ready package is announced. */
async function markFailed(ctx: OperationContext, id: string, reason: string): Promise<void> {
  const [failed] = await rows<{
    project_id: string;
    case_id: string | null;
    export_id: string | null;
  }>(
    ctx.tx,
    sql`UPDATE audit_packages SET status = 'failed', failure_reason = ${reason} WHERE id = ${id} AND status = 'queued'
        RETURNING project_id, case_id, export_id`,
  );
  if (!failed) return;
  await tellExport(ctx, failed.export_id);
  ctx.emit([
    {
      type: "audit_package.failed",
      subjectId: id,
      projectId: failed.project_id,
      ...(failed.case_id ? { caseId: failed.case_id } : {}),
      payload: { audit_package_id: id, case_id: failed.case_id, failure_reason: reason },
    },
  ]);
}

/**
 * The job in parts, so no lock is held while the PDF renders. The first transaction locks the
 * request and checks it is still queued and the requester may still generate it. Then each Case's
 * bundle is read in a transaction of its own, under share locks on its Record, the Case, and its
 * Documents, in id order, so no two Cases are ever locked at once; committing releases them. The
 * files are written and the PDF rendered outside any transaction. The last transaction locks the
 * request again, checks it is still queued, stores the ZIP (removed again if the transaction rolls
 * back), records the File, marks the request ready, and writes the audit event and the event.
 */
async function generateAuditPackageJob(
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
    // A bulk package (`isBulk`): its requester must still export (review R2-8; eow-c C16, C17).
    if (
      isBulk(row) &&
      !(await holds(ctx.tx, row.generated_by_actor_id, "project.export", row.project_id))
    ) {
      await markFailed(ctx, row.id, AUDIT_PACKAGE_EXPORT_REVOKED_REASON);
      return null;
    }
    const named = await exactlyOne<{ display_name: string; slug: string }>(
      ctx.tx,
      sql`SELECT a.display_name, p.slug FROM actors a, projects p WHERE a.id = ${row.generated_by_actor_id} AND p.id = ${row.project_id}`,
      "requesting actor",
    );
    return {
      row,
      caseIds: await casesOf(ctx, row),
      requesterName: named.display_name,
      projectSlug: named.slug,
      now: ctx.now,
      pdfRenderer: ctx.ports.pdfRenderer,
      storage: ctx.ports.storage,
      kms: ctx.ports.kms,
      timestamps: ctx.ports.timestamps ?? null,
      checkAt: checkAddress(ctx.publicUrl),
      keysAt: keysAddress(ctx.publicUrl),
    };
  });
  if (!read) return;

  const { row } = read;
  const bundles: AuditBundle[] = [];
  for (const caseId of read.caseIds) {
    bundles.push(
      await worker.transaction((ctx) =>
        buildBundle(ctx.tx, {
          caseId,
          projectId: row.project_id,
          asOf: row.as_of,
          defaults: ctx.defaults,
        }),
      ),
    );
  }
  const plan = planPackageFiles(
    packageBundle(
      bundles,
      row.case_filter ? { terms: row.case_filter, tree: row.case_filter_tree } : null,
      row.created_at,
    ),
    {
      include: row.include_file_content,
    },
  );
  const bundle = plan.bundle;
  const keys = await worker.transaction((ctx) =>
    storageKeys(
      ctx,
      plan.files.map((f) => f.fileId),
    ),
  );
  const keyOf = (fileId: string) => {
    const key = keys.get(fileId);
    if (!key) throw new Error(`File ${fileId} is not recorded.`);
    return key;
  };
  const assembled = await assembleSealed(
    {
      bundle,
      evidence: { files: plan.files, include: row.include_file_content },
      formats: row.formats,
      generatedAt: read.now,
      generatedBy: { actor_id: row.generated_by_actor_id, display_name: read.requesterName },
      pdfRenderer: read.pdfRenderer,
      checkAt: read.checkAt,
    },
    () => packageSealer(read.kms, read.keysAt, read.timestamps),
  );
  const manifestHash = sha256Hex(assembled.manifestJson);
  // What the public check of its hash answers (verify.ts), so it reads this row alone.
  const caseNumbers = bundle.cases.map((c) => c.number).sort((a, b) => a - b);
  const packageHash = assembled.manifest.package_hash;
  const stem = row.case_id ? `case-${bundle.cases[0]?.number ?? 0}` : `project-${read.projectSlug}`;

  // The ZIP goes to storage as it is made, in a place reserved in a commit of its own, its cited
  // files read from storage after every Case's locks are released, outside any transaction.
  let streamed: Awaited<ReturnType<typeof putStreamed>>;
  try {
    streamed = await putStreamed(
      worker.transaction,
      read.storage,
      {
        projectId: row.project_id,
        contentType: "application/zip",
        limit: packageLimits.bytes,
        over: () => new ZipTooLarge(),
      },
      (write) =>
        writePackageZip(write, assembled, read.now, (zip) =>
          addCitedFiles(zip, read.storage, assembled.cited, keyOf),
        ),
    );
  } catch (error) {
    if (!(error instanceof ZipTooLarge)) throw error;
    // No attempt would fit it: failed at once, with what to ask for instead.
    await worker.transaction((ctx) => markFailed(ctx, id, AUDIT_PACKAGE_TOO_LARGE_REASON));
    return;
  }
  const { reserved, stored: zipped } = streamed;
  // The sealed PDF, kept as a File of its own beside the ZIP, which its archive timestamp names, so
  // a renewal reads the PDF alone (B-4); stored only where it carries one.
  const sealedPdf = assembled.archive ? assembled.pdf : null;
  const pdfReserved = sealedPdf
    ? await putReserved(worker.transaction, read.storage, sealedPdf, {
        projectId: row.project_id,
        contentType: "application/pdf",
      })
    : null;

  await worker.transaction(async (ctx) => {
    const again = await loadForUpdate(ctx, id);
    // Another run finished it while this one rendered; the sweep removes these bytes.
    if (again?.status !== "queued") return;
    const stored = await storeReserved(ctx, reserved, zipped, {
      originalName: packageFileName(stem, row.as_of),
    });
    // Recorded before the row changes, so a failure after removes these bytes with the ZIP's.
    const pdf =
      sealedPdf && pdfReserved
        ? await storeReserved(ctx, pdfReserved, sealedPdf, {
            originalName: packageFileName(stem, row.as_of).replace(/\.zip$/, ".pdf"),
          })
        : null;
    await ctx.tx.execute(
      sql`UPDATE audit_packages SET status = 'ready', file_id = ${stored.id}, package_hash = ${packageHash}, manifest_hash = ${manifestHash},
            generator_version = ${AUDIT_PACKAGE_GENERATOR_VERSION}, generated_at = ${read.now},
            signing_key_id = ${assembled.manifest.signing?.key_id ?? null},
            timestamped_at = ${assembled.manifest.signing?.timestamp?.at ?? null},
            timestamp_authority = ${assembled.manifest.signing?.timestamp?.authority ?? null},
            case_numbers = ${integerArray(caseNumbers)}
           WHERE id = ${row.id}`,
    );
    // The archive timestamp the PDF ends with, which its renewals follow (renewal.ts), naming the PDF.
    if (assembled.archive && pdf) {
      await recordArchive(ctx, {
        projectId: row.project_id,
        auditPackageId: row.id,
        sequence: 0,
        fileId: pdf.id,
        archive: assembled.archive,
      });
    }
    const detail = {
      audit_package_id: row.id,
      case_id: row.case_id,
      as_of: row.as_of.toISOString(),
      formats: row.formats,
      file_id: stored.id,
      file_sha256: stored.sha256,
      package_hash: packageHash,
      manifest_hash: manifestHash,
      signing_key_id: assembled.manifest.signing?.key_id ?? null,
      timestamped_at: assembled.manifest.signing?.timestamp?.at ?? null,
    };
    await tellExport(ctx, row.export_id);
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "audit_package.generated",
      actorId: row.generated_by_actor_id,
      channel: "system",
      subjectKind: "audit_package",
      subjectId: row.id,
      detail,
    });
    ctx.emit([
      {
        type: "audit_package.generated",
        subjectId: row.id,
        projectId: row.project_id,
        ...(row.case_id ? { caseId: row.case_id } : {}),
        payload: detail,
        // Now, not when the job started reading: the package is ready once this commits.
        at: ctx.clock.now(),
      },
    ]);
  });
}

export const generateAuditPackage = defineJobKind({
  name: AUDIT_PACKAGE_JOB,
  payload: z.object({ audit_package_id: z.string() }),
  key: (p) => `audit-package:${p.audit_package_id}`,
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
    const row = await one<{
      generated_by_actor_id: string;
      project_id: string;
      number: number | null;
      cases: number;
    }>(
      ctx.tx,
      sql`SELECT p.created_by_actor_id AS generated_by_actor_id, p.project_id, c.number,
                 (SELECT count(*)::int FROM audit_package_cases n WHERE n.audit_package_id = p.id) AS cases
            FROM audit_packages p LEFT JOIN cases c ON c.id = p.case_id
           WHERE p.id = ${job.payload.audit_package_id}`,
    );
    if (!row) return null;
    const named = row.number === null ? count(row.cases, "case") : caseLabel(row.number);
    return {
      title: jobFailure.name("Audit package", named),
      what: `generate the audit package for ${named}`,
      ownerActorIds: [row.generated_by_actor_id],
      projectId: row.project_id,
    };
  },
});
