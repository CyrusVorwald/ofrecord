import { canonical, jobFailure } from "@ofrecord/engine";
import {
  EXPORT_DAYS,
  EXPORT_LIMIT_TEXT,
  type ExportKind,
} from "@ofrecord/schemas/contracts/exports";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import type { AuditFilter } from "../audit/read.ts";
import { readAll } from "../audit-package/files.ts";
import { putZip, storeReserved } from "../audit-package/stored.ts";
import { writeZip, type ZipEntry } from "../audit-package/zip.ts";
import { sha256Hex } from "../hash.ts";
import { defineJobKind } from "../jobs/define.ts";
import type { WorkerView } from "../jobs/kind.ts";
import { createNotice } from "../notifications/index.ts";
import { ERROR_IN_AUDIT_LOG } from "../notifications/templates.ts";
import { type EffectivePermissions, effectivePermissions } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import {
  auditLogCsv,
  type LeftOut,
  NEVER_EXPORTED,
  organizationFiles,
  TooLarge,
} from "./contents.ts";
import { exportLimits } from "./limits.ts";
import { ASSEMBLE_EXPORT_JOB, assembleKey } from "./names.ts";

/** The manifest's version of what an export holds and how it is laid out. */
const EXPORT_GENERATOR_VERSION = "1";

const EXPORT_FAILED_REASON = `The export could not be built. ${ERROR_IN_AUDIT_LOG}`;
const EXPORT_REVOKED_REASON = "The person who asked for this export may no longer export it.";
const tooLarge = `The export is larger than ${EXPORT_LIMIT_TEXT}. Export again without the files cited as evidence.`;

/** What each kind of export needs of its requester, when asked for and again when built. */
const NEEDS: Record<ExportKind, readonly string[]> = {
  organization: ["org.manage", "org.audit.read"],
  audit_log: ["org.audit.read"],
};

interface Row {
  id: string;
  kind: ExportKind;
  filters: Record<string, unknown>;
  as_of: Date;
  status: string;
  left_out: LeftOut[];
  counts: Record<string, number>;
  created_by_actor_id: string;
}

interface Package {
  id: string;
  status: "queued" | "ready" | "failed";
  failure_reason: string | null;
  slug: string;
  project: string;
  case_numbers: number[] | null;
  package_hash: string | null;
  storage_key: string | null;
  sha256: string | null;
  size_bytes: number | null;
  first_case: number | null;
  last_case: number | null;
}

/**
 * Fails an export still being built, once, with a plain reason, and tells whoever asked for it,
 * since they were told they would be emailed: the failed-job notice, saying the reason whole. A
 * job that ran out of attempts is told by the job's own failure hook, so it does not tell again.
 */
async function markFailed(ctx: OperationContext, id: string, reason: string, tell = true) {
  const [failed] = await rows<{ created_by_actor_id: string }>(
    ctx.tx,
    sql`UPDATE exports SET status = 'failed', failure_reason = ${reason}
         WHERE id = ${id} AND status IN ('queued', 'building') RETURNING created_by_actor_id`,
  );
  if (!(failed && tell)) return;
  await createNotice(ctx.tx, scopeOf(ctx), {
    kind: "job_failed",
    key: `export_failed:${id}`,
    actorId: failed.created_by_actor_id,
    projectId: null,
    caseId: null,
    assignmentId: null,
    detail: { export_id: id, said: `Your export could not be built. ${reason}` },
  });
}

/** The audit log's filters as recorded with the export, its instants read back. */
const filterOf = (row: Row): AuditFilter => {
  const f = row.filters;
  const at = (v: unknown) => (typeof v === "string" ? new Date(v) : undefined);
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  return {
    kind: str(f.kind),
    from: at(f.from),
    until: at(f.until) ?? row.as_of,
    actor_id: str(f.actor_id),
    affected_actor_id: str(f.affected_actor_id),
    own: f.own === true,
    q: str(f.q),
  };
};

/** Where a package goes in the organization export: its project, then the cases it holds. */
const packagePath = (p: Package) =>
  `packages/${p.slug}/cases-${p.first_case ?? 0}-${p.last_case ?? p.first_case ?? 0}.zip`;

/**
 * The first part, as the System: the export still being built and its requester still allowed;
 * for an organization export, its packages, waiting while any is still being generated.
 */
async function begin(ctx: OperationContext, id: string) {
  const row = await one<Row>(
    ctx.tx,
    sql`SELECT id, kind, filters, as_of, status, left_out, counts, created_by_actor_id FROM exports WHERE id = ${id} FOR UPDATE`,
  );
  if (!row || (row.status !== "queued" && row.status !== "building")) return null;
  const permissions = await effectivePermissions(ctx.tx, row.created_by_actor_id);
  if (!NEEDS[row.kind].every((p) => permissions.organization.has(p))) {
    await markFailed(ctx, id, EXPORT_REVOKED_REASON);
    return null;
  }
  const packages =
    row.kind === "organization"
      ? await rows<Package>(
          ctx.tx,
          sql`SELECT a.id, a.status, a.failure_reason, p.slug, p.name AS project, a.case_numbers, a.package_hash,
                     f.storage_key, f.sha256, f.size_bytes::float8 AS size_bytes,
                     COALESCE(c.number, (SELECT min(c2.number) FROM audit_package_cases n JOIN cases c2 ON c2.id = n.case_id WHERE n.audit_package_id = a.id)) AS first_case,
                     COALESCE(c.number, (SELECT max(c2.number) FROM audit_package_cases n JOIN cases c2 ON c2.id = n.case_id WHERE n.audit_package_id = a.id)) AS last_case
                FROM audit_packages a JOIN projects p ON p.id = a.project_id
                LEFT JOIN cases c ON c.id = a.case_id LEFT JOIN files f ON f.id = a.file_id
               WHERE a.export_id = ${id}`,
        )
      : [];
  // The last package to settle queues the assembly again.
  if (packages.some((p) => p.status === "queued")) return null;
  // The packages' bytes are summed before any is read, so an export over the limit fails at once.
  const packageBytes = packages.reduce((n, p) => n + (p.size_bytes ?? 0), 0);
  if (packageBytes > exportLimits.bytes) {
    await markFailed(ctx, id, tooLarge);
    return null;
  }
  const { display_name } = await exactlyOne<{ display_name: string }>(
    ctx.tx,
    sql`SELECT display_name FROM actors WHERE id = ${row.created_by_actor_id}`,
    "requester",
  );
  const organization = await exactlyOne<{ id: string; name: string; slug: string }>(
    ctx.tx,
    sql`SELECT id, name, slug FROM organizations WHERE id = ${ctx.session.organizationId}`,
    "organization",
  );
  return {
    row,
    permissions,
    packages,
    packageBytes,
    readAt: ctx.now,
    requester: display_name,
    organization,
    storage: ctx.ports.storage,
  };
}

/** The files a package's place holds, its bytes checked against the File's SHA-256. */
async function packageEntries(
  storage: OperationContext["ports"]["storage"],
  packages: readonly Package[],
): Promise<{ entries: ZipEntry[]; leftOut: LeftOut[] }> {
  const entries: ZipEntry[] = [];
  const leftOut: LeftOut[] = [];
  for (const p of packages) {
    const path = packagePath(p);
    if (p.status !== "ready" || !p.storage_key) {
      leftOut.push({
        what: path,
        why: p.failure_reason ?? "Its audit package could not be generated.",
      });
      continue;
    }
    const body = await storage.read(p.storage_key);
    if (!body) throw new Error(`The stored bytes of audit package ${p.id} are missing.`);
    const data = await readAll(body);
    if (sha256Hex(data) !== p.sha256)
      throw new Error(`The stored bytes of audit package ${p.id} do not match their SHA-256.`);
    entries.push({ path, data });
  }
  return { entries, leftOut };
}

export interface Assembled {
  zip: Uint8Array;
  manifest: Record<string, unknown>;
  counts: Record<string, number>;
  leftOut: LeftOut[];
}

/**
 * The ZIP: `manifest.json` first, naming the export, who asked and when, what it holds with each
 * file's size and SHA-256 in path order, and what it left out; then the files in path order, each
 * timed at the export's instant, so the same records give the same bytes.
 */
export function assembleZip(input: {
  exportId: string;
  kind: ExportKind;
  asOf: Date;
  organization: { id: string; name: string; slug: string };
  requestedBy: { actor_id: string; display_name: string };
  filters: Record<string, unknown>;
  /**
   * When the organization's own name, settings, and members' standing were read, which is when
   * the assembly ran; everything else is as of `asOf`. Absent for an audit log, all as of `asOf`.
   */
  readAt?: Date | undefined;
  entries: ZipEntry[];
  counts: Record<string, number>;
  leftOut: LeftOut[];
  packages?:
    | {
        path: string;
        audit_package_id: string;
        project: string;
        case_numbers: number[];
        package_hash: string | null;
      }[]
    | undefined;
}): Assembled {
  const files = [...input.entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = {
    export_id: input.exportId,
    kind: input.kind,
    generator_version: EXPORT_GENERATOR_VERSION,
    organization: input.organization,
    as_of: input.asOf.toISOString(),
    ...(input.readAt ? { read_at: input.readAt.toISOString() } : {}),
    requested_by: input.requestedBy,
    filters: input.filters,
    counts: input.counts,
    files: files.map((f) => ({
      path: f.path,
      size_bytes: f.data.byteLength,
      sha256: sha256Hex(f.data),
    })),
    ...(input.packages ? { packages: input.packages } : {}),
    left_out: input.leftOut,
    never_exported: NEVER_EXPORTED,
  };
  const zip = writeZip(
    [
      { path: "manifest.json", data: new TextEncoder().encode(`${canonical(manifest, 2)}\n`) },
      ...files,
    ],
    { modifiedAt: input.asOf },
  );
  return { zip, manifest, counts: input.counts, leftOut: input.leftOut };
}

/** The contents, read under the requester's own session, so the export holds only what they read. */
async function contents(
  worker: Pick<WorkerView, "actingAs">,
  read: NonNullable<Awaited<ReturnType<typeof begin>>>,
) {
  const { row, permissions } = read;
  const requester = {
    id: row.created_by_actor_id,
    kind: "member" as const,
    displayName: read.requester,
  };
  if (row.kind === "audit_log") {
    const log = await worker.actingAs(requester, (ctx) =>
      auditLogCsv(ctx.tx, filterOf(row), exportLimits.bytes),
    );
    return {
      entries: [{ path: "audit-log.csv", data: log.data }],
      counts: { events: log.count },
      leftOut: [],
      packages: undefined,
    };
  }
  const everyProject = row.left_out.length === 0;
  const own = await worker.actingAs(requester, (ctx) =>
    organizationFiles(ctx.tx, {
      asOf: row.as_of,
      permissions: permissions as EffectivePermissions,
      everyProject,
      budget: exportLimits.bytes - read.packageBytes,
    }),
  );
  const packed = await packageEntries(read.storage, read.packages);
  const cases = read.packages.reduce((n, p) => n + (p.case_numbers?.length ?? 0), 0);
  return {
    entries: [...own.entries, ...packed.entries],
    counts: { ...own.counts, packages: packed.entries.length, cases },
    leftOut: [...row.left_out, ...own.leftOut, ...packed.leftOut],
    packages: read.packages
      .filter((p) => p.status === "ready")
      .map((p) => ({
        path: packagePath(p),
        audit_package_id: p.id,
        project: p.project,
        case_numbers: p.case_numbers ?? [],
        package_hash: p.package_hash,
      })),
  };
}

/**
 * Builds an export (wave 7, SET-X6 and SA-3) in parts, holding no lock while it reads or zips: the
 * System checks it is still being built and its requester still allowed, and for an organization
 * export that its last package settled; the contents are read as the requester; the ZIP is
 * stored in a place reserved first; and the last part, as the System, marks it ready until it
 * expires, records it, tells the requester by email, and queues its expiry.
 */
async function build(worker: Pick<WorkerView, "transaction" | "actingAs">, id: string) {
  const read = await worker.transaction((ctx) => begin(ctx, id));
  if (!read) return;
  const { row } = read;
  let parts: Awaited<ReturnType<typeof contents>>;
  try {
    parts = await contents(worker, read);
  } catch (error) {
    if (!(error instanceof TooLarge)) throw error;
    await worker.transaction((ctx) => markFailed(ctx, id, tooLarge));
    return;
  }
  const assembled = assembleZip({
    exportId: row.id,
    kind: row.kind,
    asOf: row.as_of,
    organization: read.organization,
    requestedBy: { actor_id: row.created_by_actor_id, display_name: read.requester },
    filters: row.filters,
    ...(row.kind === "organization" ? { readAt: read.readAt } : {}),
    ...parts,
  });
  if (assembled.zip.byteLength > exportLimits.bytes) {
    await worker.transaction((ctx) => markFailed(ctx, id, tooLarge));
    return;
  }
  const zipType = "application/zip";
  const reserved = await putZip(worker, read.storage, assembled.zip, null);
  await worker.transaction(async (ctx) => {
    const again = await one<{ status: string }>(
      ctx.tx,
      sql`SELECT status FROM exports WHERE id = ${id} FOR UPDATE`,
    );
    // Another run finished it meanwhile; the sweep removes these bytes.
    if (again?.status !== "queued" && again?.status !== "building") return;
    const stamp = row.as_of.toISOString().slice(0, 10);
    const stored = await storeReserved(ctx, reserved, assembled.zip, {
      contentType: zipType,
      originalName: `${read.organization.slug}-${row.kind === "organization" ? "export" : "audit-log"}-${stamp}.zip`,
    });
    const expiresAt = new Date(ctx.now.getTime() + EXPORT_DAYS * 24 * 60 * 60 * 1000);
    await ctx.tx.execute(
      sql`UPDATE exports SET status = 'ready', file_id = ${stored.id}, sha256 = ${stored.sha256},
            size_bytes = ${assembled.zip.byteLength}, counts = ${jsonb(assembled.counts)},
            left_out = ${jsonb(assembled.leftOut)}, ready_at = ${ctx.now}, expires_at = ${expiresAt}
           WHERE id = ${id}`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "export.ready",
      // The System built it; whoever asked is the person it was built for.
      actorId: null,
      affected: { actorId: row.created_by_actor_id },
      channel: "system",
      subjectKind: "export",
      subjectId: id,
      detail: {
        export_id: id,
        kind: row.kind,
        file_id: stored.id,
        file_sha256: stored.sha256,
        size_bytes: assembled.zip.byteLength,
        counts: assembled.counts,
      },
    });
    await createNotice(ctx.tx, scopeOf(ctx), {
      kind: "export_ready",
      key: `export_ready:${id}`,
      actorId: row.created_by_actor_id,
      projectId: null,
      caseId: null,
      assignmentId: null,
      detail: { export_id: id, what: row.kind, until: expiresAt.toISOString() },
    });
    await expireExport.enqueue(ctx.tx, scopeOf(ctx), { export_id: id }, { runAt: expiresAt });
  });
}

export const assembleExport = defineJobKind({
  name: ASSEMBLE_EXPORT_JOB,
  payload: z.object({ export_id: z.string() }),
  key: (p) => assembleKey(p.export_id),
  keyMode: "waiting",
  maxAttempts: 3,
  /** Reading every package and zipping them takes a while; the lease is renewed as it runs. */
  leaseSeconds: 600,
  async perform(job, worker) {
    await build(worker, job.payload.export_id);
  },
  /** An export that ran out of attempts is failed with a plain reason, so it never stays building. */
  async onFailed(ctx, job) {
    await markFailed(ctx, job.payload.export_id, EXPORT_FAILED_REASON, false);
  },
  /** Raised to the requester by notice. */
  async failure(ctx, job) {
    const row = await one<{ kind: ExportKind; created_by_actor_id: string }>(
      ctx.tx,
      sql`SELECT kind, created_by_actor_id FROM exports WHERE id = ${job.payload.export_id}`,
    );
    if (!row) return null;
    const what = row.kind === "organization" ? "the organization" : "the audit log";
    return {
      title: jobFailure.name("Export", what),
      what: `build the export of ${what} you asked for`,
      ownerActorIds: [row.created_by_actor_id],
      projectId: null,
    };
  },
});

/**
 * An export's file goes 7 days after it is ready, as GitHub's export link lapses (docs/security.md,
 * Retention): a copy, whose records stay where retention and legal holds keep them. The row stays,
 * expired, with its hash, so the audit log and the list still say what was exported.
 */
const expireExport = defineJobKind({
  name: "expire-export",
  payload: z.object({ export_id: z.string() }),
  key: (p) => `export-expiry:${p.export_id}`,
  maxAttempts: 5,
  leaseSeconds: 60,
  /** A file kept past its days is told to the person who asked for it (principle 2). */
  async failure(ctx, job) {
    const row = await one<{ created_by_actor_id: string }>(
      ctx.tx,
      sql`SELECT created_by_actor_id FROM exports WHERE id = ${job.payload.export_id}`,
    );
    return row
      ? {
          title: jobFailure.name("Export expiry"),
          what: `remove the file of an export you asked for after ${EXPORT_DAYS} days`,
          ownerActorIds: [row.created_by_actor_id],
          projectId: null,
        }
      : null;
  },
  async handler(ctx, job) {
    const row = await one<{ status: string; expires_at: Date | null; storage_key: string | null }>(
      ctx.tx,
      sql`SELECT x.status, x.expires_at, f.storage_key FROM exports x LEFT JOIN files f ON f.id = x.file_id
           WHERE x.id = ${job.payload.export_id} FOR UPDATE OF x`,
    );
    if (row?.status !== "ready" || !row.expires_at || row.expires_at > ctx.now) return;
    // The bytes go first: a delete that fails fails this attempt, which is tried again and, at
    // the last, told to the requester, so the row never says a file was removed that is still kept.
    if (row.storage_key) await ctx.ports.storage.delete(row.storage_key);
    await ctx.tx.execute(
      sql`UPDATE exports SET status = 'expired' WHERE id = ${job.payload.export_id}`,
    );
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "export.expired",
      actorId: null,
      channel: "system",
      subjectKind: "export",
      subjectId: job.payload.export_id,
    });
  },
});

/** How long an organization export may wait for its packages before it is failed. */
export const EXPORT_DEADLINE_MS = 24 * 60 * 60 * 1000;
const STALLED_REASON = "Its audit packages were not all ready within a day. Ask for a new one.";

/**
 * An organization export still waiting a day after it was asked for is failed and its requester
 * told (wave 7), so a stalled worker never holds the one export at a time open for ever.
 */
export const exportDeadline = defineJobKind({
  name: "export-deadline",
  payload: z.object({ export_id: z.string() }),
  key: (p) => `export-deadline:${p.export_id}`,
  maxAttempts: 5,
  leaseSeconds: 60,
  /** A deadline that could not be kept is told to the person who asked for the export. */
  async failure(ctx, job) {
    const row = await one<{ created_by_actor_id: string }>(
      ctx.tx,
      sql`SELECT created_by_actor_id FROM exports WHERE id = ${job.payload.export_id}`,
    );
    return row
      ? {
          title: jobFailure.name("Export deadline"),
          what: "end an export whose audit packages were not ready within a day",
          ownerActorIds: [row.created_by_actor_id],
          projectId: null,
        }
      : null;
  },
  async handler(ctx, job) {
    await markFailed(ctx, job.payload.export_id, STALLED_REASON);
  },
});

export const exportJobKinds = [assembleExport, expireExport, exportDeadline];
