import { canonical, count, jobFailure } from "@ofrecord/engine";
import { listCases, listRecords } from "@ofrecord/schemas";
import { EXPORT_DAYS, EXPORT_LIMIT_TEXT } from "@ofrecord/schemas/contracts/exports";
import { type ExportKind, listExportKinds, type PermissionName } from "@ofrecord/schemas/lists";
import { groupDigits } from "@ofrecord/schemas/number-format";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import type { AuditFilter } from "../audit/read.ts";
import { putStreamed, type Reserved, storeReserved } from "../documents/stored.ts";
import { exportChanged } from "../events.ts";
import { defineJobKind } from "../jobs/define.ts";
import type { WorkerView } from "../jobs/kind.ts";
import { createNotice, noticeKey } from "../notifications/index.ts";
import { ERROR_IN_AUDIT_LOG } from "../notifications/templates.ts";
import { type EffectivePermissions, effectivePermissions, readAllCases } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { measure, type Written, zipWriter } from "../zip.ts";
import {
  auditLogCsv,
  type ExportZip,
  type LeftOut,
  NEVER_EXPORTED,
  organizationFiles,
  TooLarge,
} from "./contents.ts";
import { exportLimits, tooManyRows } from "./limits.ts";
import { caseListCsv, type ReadScope, recordListCsv, written } from "./list-files.ts";
import { ASSEMBLE_EXPORT_JOB, assembleKey } from "./names.ts";

/** The manifest's version of what an export holds and how it is laid out. */
const EXPORT_GENERATOR_VERSION = "2";

const EXPORT_FAILED_REASON = `The export could not be built. ${ERROR_IN_AUDIT_LOG}`;
const EXPORT_REVOKED_REASON = "The person who asked for this export may no longer export it.";
const tooLarge = `The export is larger than ${EXPORT_LIMIT_TEXT}. Export again without the files cited as evidence.`;

/** What each kind of export needs of its requester, when asked for and again when built. */
const NEEDS: Record<ExportKind, readonly PermissionName[]> = {
  organization: ["org.manage", "org.audit.read"],
  audit_log: ["org.audit.read"],
  // A list's export needs only that its requester still reads where it was made (`readsList`).
  case_list: [],
  record_list: [],
};

/**
 * What a project's packages need of an organization export's requester, when it is asked for, when
 * it is built and when it is downloaded (eow-c C17): every case read, packages generated, and the
 * project's lists exported, as Linear's one export permission also holds its workspace export.
 */
const PACKAGE_NEEDS = [
  "project.read",
  readAllCases,
  "project.audit_package.generate",
  "project.export",
] as const;

/** Why a project's cases are left out of an organization export. */
export const PACKAGES_LEFT_OUT =
  "You may not read every case of this project, generate its audit packages, or export from it.";

/** Whether `permissions` still hold what a project's packages in an organization export need. */
export const holdsPackages = (permissions: EffectivePermissions, projectId: string) =>
  PACKAGE_NEEDS.every((p) => permissions.project(projectId).has(p));

/** Whether an export is of a list a person read (wave 7, RL-1), which they read and download. */
export const isListExport = (kind: string) => (listExportKinds as readonly string[]).includes(kind);

/** What a list export keeps to build its file again as its requester. */
interface ListFilters {
  list_name: string;
  input: Record<string, unknown>;
  columns?: string[];
  only?: string[];
  /** The projects left out when it was asked for, and each named (review S2). */
  left_out_projects?: string[];
  left_out?: { what: string; why: string }[];
}

/**
 * Whether the requester still reads and may export what a list export holds (second review S1;
 * `project.export`, owner, 27 October): once built, every project whose rows its file holds, and
 * for a case list read whole, every case of it, not only their own; before, the project its list
 * names. An organization's object's records with no project are read by every member, so they
 * need only that the requester may export somewhere (`exportsAnywhere`), checked when asked.
 */
export function readsList(
  permissions: EffectivePermissions,
  row: { filters: Record<string, unknown>; read_scope: ReadScope | null },
) {
  const projectId = (row.filters as unknown as ListFilters).input?.project_id;
  const scope = row.read_scope ?? {
    project_ids: typeof projectId === "string" ? [projectId] : [],
  };
  const whole = scope.all_cases === true;
  if (scope.project_ids.length === 0) return exportsAnywhere(permissions);
  return scope.project_ids.every((id) => {
    const held = permissions.project(id);
    return (
      held.has("project.read") && held.has("project.export") && (!whole || held.has(readAllCases))
    );
  });
}

/**
 * Whether a person may export anything: `project.export` across the organization or in a project,
 * which an organization's records of no project need, since every member reads them.
 */
const exportsAnywhere = (permissions: EffectivePermissions) =>
  permissions.organization.has("project.export") ||
  Object.values(permissions.projects()).some((held) => held.includes("project.export"));

/** How many rows each page of a list export reads in the background, all in one snapshot. */
const LIST_PAGE = 500;

interface Row {
  id: string;
  kind: ExportKind;
  filters: Record<string, unknown>;
  as_of: Date;
  status: string;
  left_out: LeftOut[];
  counts: Record<string, number>;
  created_by_actor_id: string;
  read_scope: ReadScope | null;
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
  // The export's page and list, and its toast, read it again on this, with no poll (A-5).
  if (failed) ctx.emit([exportChanged(id, "failed")]);
  if (!(failed && tell)) return;
  await createNotice(ctx.tx, scopeOf(ctx), {
    kind: "job_failed",
    key: noticeKey.exportFailed(id),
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
    about_actor_id: str(f.about_actor_id),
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
    sql`SELECT id, kind, filters, as_of, status, left_out, counts, created_by_actor_id, read_scope FROM exports WHERE id = ${id} FOR UPDATE`,
  );
  if (!row || (row.status !== "queued" && row.status !== "building")) return null;
  const permissions = await effectivePermissions(ctx.tx, row.created_by_actor_id);
  const allowed = isListExport(row.kind)
    ? readsList(permissions, row)
    : NEEDS[row.kind].every((p) => permissions.organization.has(p));
  if (!allowed) {
    await markFailed(ctx, id, EXPORT_REVOKED_REASON);
    return null;
  }
  const asked =
    row.kind === "organization"
      ? await rows<Package & { project_id: string }>(
          ctx.tx,
          sql`SELECT a.id, a.status, a.failure_reason, a.project_id, p.slug, p.name AS project, a.case_numbers, a.package_hash,
                     f.storage_key, f.sha256, f.size_bytes::float8 AS size_bytes,
                     COALESCE(c.number, (SELECT min(c2.number) FROM audit_package_cases n JOIN cases c2 ON c2.id = n.case_id WHERE n.audit_package_id = a.id)) AS first_case,
                     COALESCE(c.number, (SELECT max(c2.number) FROM audit_package_cases n JOIN cases c2 ON c2.id = n.case_id WHERE n.audit_package_id = a.id)) AS last_case
                FROM audit_packages a JOIN projects p ON p.id = a.project_id
                LEFT JOIN cases c ON c.id = a.case_id LEFT JOIN files f ON f.id = a.file_id
               WHERE a.export_id = ${id}`,
        )
      : [];
  // The last package to settle queues the assembly again.
  if (asked.some((p) => p.status === "queued")) return null;
  // A project whose cases the requester may no longer read whole, package or export is left out
  // and named, as it would have been when the export was asked for (eow-c C17).
  const packages = asked.filter((p) => holdsPackages(permissions, p.project_id));
  const dropped = [...new Set(asked.filter((p) => !packages.includes(p)).map((p) => p.project))];
  row.left_out = [
    ...row.left_out,
    ...dropped.sort().map((name) => ({ what: `The cases of ${name}`, why: PACKAGES_LEFT_OUT })),
  ];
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
    readAt: ctx.now,
    requester: display_name,
    organization,
    storage: ctx.ports.storage,
  };
}

/**
 * Each ready package's ZIP, stored in the archive as it is read (runtime audit R2-6): a first read
 * checks its bytes against the File's SHA-256 and size and takes their CRC, which the entry's
 * header needs before its data; the second read is piped in and checked against the same, so the
 * archive never holds bytes its manifest does not describe, though they changed or went between
 * the reads. Holds one chunk at a time. Answers how many it held and what it left out.
 */
async function packageEntries(
  storage: OperationContext["ports"]["storage"],
  packages: readonly Package[],
  zip: ArchiveZip,
): Promise<{ count: number; leftOut: LeftOut[] }> {
  const leftOut: LeftOut[] = [];
  let count = 0;
  const bytesOf = async (p: Package & { storage_key: string }) => {
    const body = await storage.read(p.storage_key);
    if (!body) throw new Error(`The stored bytes of audit package ${p.id} are missing.`);
    return body;
  };
  for (const p of packages) {
    const path = packagePath(p);
    if (p.status !== "ready" || !p.storage_key) {
      leftOut.push({
        what: path,
        why: p.failure_reason ?? "Its audit package could not be generated.",
      });
      continue;
    }
    const stored = { ...p, storage_key: p.storage_key };
    const known = await measure(await bytesOf(stored));
    if (known.sha256 !== p.sha256 || known.size !== p.size_bytes)
      throw new Error(`The stored bytes of audit package ${p.id} do not match their SHA-256.`);
    await zip.addStored(path, known, await bytesOf(stored));
    count += 1;
  }
  return { count, leftOut };
}

/** The export's ZIP as its files go in, each one's path, size and SHA-256 kept for the manifest. */
type ArchiveZip = ExportZip & {
  addStored(
    path: string,
    known: { size: number; crc: number; sha256: string },
    source: AsyncIterable<Uint8Array>,
  ): Promise<unknown>;
};

/** What the archive's own files say: what it counted and what it left out. */
interface Filled {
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
}

/**
 * Writes the export's ZIP to `write` as it is made (runtime audit R2-6): the files `fill` adds,
 * then `manifest.json` last, naming the export, who asked and when, what it holds with each file's
 * size and SHA-256 in path order, and what it left out. Every entry is timed at the export's
 * instant, so the same records give the same bytes.
 */
export async function writeArchive(
  write: (chunk: Uint8Array) => Promise<void>,
  head: {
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
  },
  fill: (zip: ArchiveZip) => Promise<Filled>,
): Promise<Filled> {
  const zip = zipWriter(write, { modifiedAt: head.asOf });
  const files: Written[] = [];
  const kept = async (written: Promise<Written>) => {
    files.push(await written);
  };
  const filled = await fill({
    add: (entry) => kept(zip.add(entry)),
    addDeflated: (path, source) => kept(zip.addDeflated(path, source)),
    addStored: (path, known, source) => kept(zip.addStored(path, known, source)),
  });
  const manifest = {
    export_id: head.exportId,
    kind: head.kind,
    generator_version: EXPORT_GENERATOR_VERSION,
    organization: head.organization,
    as_of: head.asOf.toISOString(),
    ...(head.readAt ? { read_at: head.readAt.toISOString() } : {}),
    requested_by: head.requestedBy,
    filters: head.filters,
    counts: filled.counts,
    files: files
      .map((f) => ({ path: f.path, size_bytes: f.size, sha256: f.sha256 }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    ...(filled.packages ? { packages: filled.packages } : {}),
    left_out: filled.leftOut,
    never_exported: NEVER_EXPORTED,
  };
  await zip.add({
    path: "manifest.json",
    data: new TextEncoder().encode(`${canonical(manifest, 2)}\n`),
  });
  await zip.finish();
  return filled;
}

/**
 * The contents, read under the requester's own session, so the export holds only what they read:
 * one read-only snapshot for every page of the organization's files, committed before the packages,
 * which need no database, are streamed in.
 */
function contents(
  worker: Pick<WorkerView, "actingAs">,
  read: NonNullable<Awaited<ReturnType<typeof begin>>>,
) {
  const { row, permissions } = read;
  const requester = {
    id: row.created_by_actor_id,
    kind: "member" as const,
    displayName: read.requester,
  };
  return async (zip: ArchiveZip): Promise<Filled> => {
    if (row.kind === "audit_log") {
      const log = { events: 0 };
      await worker.actingAs(
        requester,
        (ctx) => zip.addDeflated("audit-log.csv", auditLogCsv(ctx.tx, filterOf(row), log)),
        { snapshot: true },
      );
      return { counts: { events: log.events }, leftOut: [] };
    }
    const own = await worker.actingAs(
      requester,
      (ctx) =>
        organizationFiles(
          ctx.tx,
          {
            asOf: row.as_of,
            permissions: permissions as EffectivePermissions,
            everyProject: row.left_out.length === 0,
          },
          zip,
        ),
      { snapshot: true },
    );
    const packed = await packageEntries(read.storage, read.packages, zip);
    const cases = read.packages.reduce((n, p) => n + (p.case_numbers?.length ?? 0), 0);
    return {
      counts: { ...own.counts, packages: packed.count, cases },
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
  };
}

/**
 * Writes an export's file straight to storage as `write` makes it (runtime audit R2-6; second
 * review B1): a place reserved in a commit of its own, the bytes hashed and counted as they pass,
 * the upload ended past the export's limit and its bytes left to the sweep, when the export is
 * failed with `tooBig`. Answers the place, what was stored, and what `write` answered, or null
 * once the export was failed.
 */
async function storedAs<T>(
  worker: Pick<WorkerView, "transaction">,
  read: { row: Row; storage: OperationContext["ports"]["storage"] },
  contentType: string,
  tooBig: string | (() => string),
  write: (sink: { write: (chunk: Uint8Array) => Promise<void> }) => Promise<T>,
) {
  try {
    return await putStreamed(
      worker.transaction,
      read.storage,
      { projectId: null, contentType, limit: exportLimits.bytes, over: () => new TooLarge() },
      (chunk) => write({ write: chunk }),
    );
  } catch (error) {
    // The upload ended unfinished; whatever storage kept of it stays unconfirmed, for the sweep.
    if (!(error instanceof TooLarge)) throw error;
    const why = typeof tooBig === "string" ? tooBig : tooBig();
    await worker.transaction((ctx) => markFailed(ctx, read.row.id, why));
    return null;
  }
}

/**
 * Builds an export (wave 7, SET-X6 and SA-3) in parts, holding no lock while it reads or zips: the
 * System checks it is still being built and its requester still allowed, and for an organization
 * export that its last package settled; a place for the ZIP is reserved in a commit of its own;
 * the ZIP is written straight to storage as its contents are read as the requester, so no part of
 * it is held whole, and past the limit the upload ends, its bytes left to the sweep; and the last
 * part, as the System, marks it ready until it expires, records it, tells the requester by email,
 * and queues its expiry. A transaction left idle past the database's limit by a stalled upload fails the attempt,
 * which the job tries again.
 */
async function build(worker: Pick<WorkerView, "transaction" | "actingAs">, id: string) {
  const read = await worker.transaction((ctx) => begin(ctx, id));
  if (!read) return;
  if (isListExport(read.row.kind)) return buildList(worker, read);
  const { row } = read;
  const archive = await storedAs(worker, read, "application/zip", tooLarge, (sink) =>
    writeArchive(
      sink.write,
      {
        exportId: row.id,
        kind: row.kind,
        asOf: row.as_of,
        organization: read.organization,
        requestedBy: { actor_id: row.created_by_actor_id, display_name: read.requester },
        filters: row.filters,
        ...(row.kind === "organization" ? { readAt: read.readAt } : {}),
      },
      contents(worker, read),
    ),
  );
  if (!archive) return;
  const { reserved, stored, made: filled } = archive;
  const stamp = row.as_of.toISOString().slice(0, 10);
  await worker.transaction((ctx) =>
    readied(ctx, row, reserved, stored, filled, {
      originalName: `${read.organization.slug}-${row.kind === "organization" ? "export" : "audit-log"}-${stamp}.zip`,
      // What its Inbox row and notice say was exported (second review S3).
      said:
        row.kind === "organization"
          ? `everything ${read.organization.name} holds`
          : `the audit log of ${read.organization.name}`,
      // The projects whose packages it holds, which its download reads again (eow-c review 3).
      ...(row.kind === "organization"
        ? {
            scope: {
              project_ids: [
                ...new Set(
                  read.packages.filter((p) => p.status === "ready").map((p) => p.project_id),
                ),
              ].sort(),
            },
          }
        : {}),
    }),
  );
}

/**
 * The last part, as the System, once the file is stored: the export ready until it expires, its
 * file named, recorded, its requester told by notice, in their Inbox and by email, and its expiry
 * queued. Another run that finished it meanwhile leaves these bytes to the sweep.
 */
async function readied(
  ctx: OperationContext,
  row: Row,
  reserved: Reserved,
  stored: { sha256: string; size: number },
  filled: Pick<Filled, "counts" | "leftOut">,
  meta: { originalName: string; said: string; scope?: ReadScope; readAt?: Date },
) {
  const id = row.id;
  const again = await one<{ status: string }>(
    ctx.tx,
    sql`SELECT status FROM exports WHERE id = ${id} FOR UPDATE`,
  );
  if (again?.status !== "queued" && again?.status !== "building") return;
  // Who asked may have lost what the file holds while it was built: it is failed, never readied.
  if (meta.scope && isListExport(row.kind)) {
    const permissions = await effectivePermissions(ctx.tx, row.created_by_actor_id);
    if (!readsList(permissions, { filters: row.filters, read_scope: meta.scope })) {
      await markFailed(ctx, id, EXPORT_REVOKED_REASON);
      return;
    }
  }
  const file = await storeReserved(ctx, reserved, stored, { originalName: meta.originalName });
  const expiresAt = new Date(ctx.now.getTime() + EXPORT_DAYS * 24 * 60 * 60 * 1000);
  await ctx.tx.execute(
    sql`UPDATE exports SET status = 'ready', file_id = ${file.id}, sha256 = ${file.sha256},
          size_bytes = ${stored.size}, counts = ${jsonb(filled.counts)}, filename = ${meta.originalName},
          left_out = ${jsonb(filled.leftOut)}, ready_at = ${ctx.now}, expires_at = ${expiresAt},
          read_scope = ${meta.scope ? jsonb(meta.scope) : null}
         WHERE id = ${id}`,
  );
  ctx.emit([exportChanged(id, "ready")]);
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
      file_id: file.id,
      file_sha256: file.sha256,
      size_bytes: stored.size,
      counts: filled.counts,
      // When a list's rows were read, which its request precedes (second review N3).
      ...(meta.readAt ? { read_at: meta.readAt.toISOString() } : {}),
    },
  });
  await createNotice(ctx.tx, scopeOf(ctx), {
    kind: "export_ready",
    key: noticeKey.exportReady(id),
    actorId: row.created_by_actor_id,
    projectId: null,
    caseId: null,
    assignmentId: null,
    detail: {
      export_id: id,
      what: row.kind,
      until: expiresAt.toISOString(),
      said: meta.said,
      ...(meta.readAt ? { read_at: meta.readAt.toISOString() } : {}),
    },
  });
  await expireExport.enqueue(ctx.tx, scopeOf(ctx), { export_id: id }, { runAt: expiresAt });
}

/**
 * A list's export (wave 7, RL-1): its CSV built as its requester, every page in one read-only
 * snapshot, so the file is one state of the list, the same columns and cells as the file answered
 * at once; written to storage a page at a time as it is read (second review B1), so no more than a
 * page and its lines is held, hashed as it goes, and refused once past the export's size; stored
 * as a .csv under the name it was asked with, with what reading it took (second review S1).
 */
async function buildList(
  worker: Pick<WorkerView, "transaction" | "actingAs">,
  read: NonNullable<Awaited<ReturnType<typeof begin>>>,
) {
  const { row } = read;
  const f = row.filters as unknown as ListFilters;
  const requester = {
    id: row.created_by_actor_id,
    kind: "member" as const,
    displayName: read.requester,
  };
  const file = written();
  const encoder = new TextEncoder();
  let readAt: Date | undefined;
  const noun = (f as { noun?: { one: string; many: string } }).noun ?? {
    one: row.kind === "case_list" ? "case" : "record",
    many: row.kind === "case_list" ? "cases" : "records",
  };
  // The list may have grown past what an export holds since it was asked for (eow-c C18): its
  // rows are counted again as they are written, and past the most the upload ends.
  const overRows = () => file.count > exportLimits.rows || (file.total ?? 0) > exportLimits.rows;
  const kept = await storedAs(
    worker,
    read,
    "text/csv",
    () =>
      overRows()
        ? tooManyRows(noun.many)
        : `The list's file is larger than ${EXPORT_LIMIT_TEXT}. Narrow the filter or the search.`,
    (sink) =>
      worker.actingAs(
        requester,
        async (ctx) => {
          readAt = ctx.now;
          const chunks =
            row.kind === "case_list"
              ? caseListCsv(
                  ctx,
                  listCases.input.parse(f.input),
                  { only: f.only, size: LIST_PAGE },
                  file,
                )
              : recordListCsv(
                  ctx,
                  listRecords.input.parse(f.input),
                  {
                    columns: f.columns,
                    only: f.only,
                    leftOut: f.left_out_projects,
                    size: LIST_PAGE,
                  },
                  file,
                );
          for await (const chunk of chunks) {
            if (overRows()) throw new TooLarge();
            await sink.write(encoder.encode(chunk));
          }
        },
        { snapshot: true },
      ),
  );
  if (!kept) return;
  const many = countOf(file.count, noun, (f as { requested?: number }).requested);
  await worker.transaction(async (ctx) => {
    const named = await one<{ filename: string | null }>(
      ctx.tx,
      sql`SELECT filename FROM exports WHERE id = ${row.id}`,
    );
    await readied(
      ctx,
      row,
      kept.reserved,
      kept.stored,
      {
        counts: { [row.kind === "case_list" ? "cases" : "records"]: file.count },
        leftOut: f.left_out ?? [],
      },
      {
        originalName: named?.filename ?? `${f.list_name}.csv`,
        said: `${f.list_name} (${many})`,
        scope: file.scope,
        ...(readAt ? { readAt } : {}),
      },
    );
  });
}

/**
 * A list's rows in words, and the count when it was asked for where the list has changed since,
 * since the file holds the list as it stood when it was built (re-check R3-S2): "12,355 cases,
 * 12,340 when you asked".
 */
function countOf(n: number, noun: { one: string; many: string }, requested?: number) {
  return requested === undefined || requested === n
    ? count(n, noun.one, noun.many)
    : `${count(n, noun.one, noun.many)}, ${groupDigits(String(requested))} when you asked`;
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
    const what =
      row.kind === "organization"
        ? "the organization"
        : row.kind === "audit_log"
          ? "the audit log"
          : "a list";
    return {
      title: jobFailure.name("Export", what),
      what: `build the export of ${what} you asked for`,
      ownerActorIds: [row.created_by_actor_id],
      projectId: null,
    };
  },
});

/** A job about an export that ran out of attempts, raised to whoever asked for the export. */
async function toldRequester(
  ctx: OperationContext,
  exportId: string,
  said: { title: string; what: string },
) {
  const row = await one<{ created_by_actor_id: string }>(
    ctx.tx,
    sql`SELECT created_by_actor_id FROM exports WHERE id = ${exportId}`,
  );
  return row ? { ...said, ownerActorIds: [row.created_by_actor_id], projectId: null } : null;
}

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
  failure: (ctx, job) =>
    toldRequester(ctx, job.payload.export_id, {
      title: jobFailure.name("Export expiry"),
      what: `remove the file of an export you asked for after ${EXPORT_DAYS} days`,
    }),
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
    ctx.emit([exportChanged(job.payload.export_id, "expired")]);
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
/**
 * How long a list's export may take (second review N5): a list at the ceiling is built in minutes,
 * so two hours is a worker that never reached it.
 */
export const LIST_EXPORT_DEADLINE_MS = 2 * 60 * 60 * 1000;
const STALLED_REASON = "Its audit packages were not all ready within a day. Ask for a new one.";
const LIST_STALLED_REASON = "It was not built within two hours. Export the list again.";

/**
 * An export still being built at its deadline, a day for an organization's and two hours for a
 * list's, is failed and its requester told (wave 7), so a stalled worker never holds the one
 * export at a time open for ever.
 */
export const exportDeadline = defineJobKind({
  name: "export-deadline",
  payload: z.object({ export_id: z.string() }),
  key: (p) => `export-deadline:${p.export_id}`,
  maxAttempts: 5,
  leaseSeconds: 60,
  /** A deadline that could not be kept is told to the person who asked for the export. */
  failure: (ctx, job) =>
    toldRequester(ctx, job.payload.export_id, {
      title: jobFailure.name("Export deadline"),
      what: "end an export that was not built in time",
    }),
  async handler(ctx, job) {
    const row = await one<{ kind: ExportKind }>(
      ctx.tx,
      sql`SELECT kind FROM exports WHERE id = ${job.payload.export_id}`,
    );
    if (!row) return;
    await markFailed(
      ctx,
      job.payload.export_id,
      isListExport(row.kind) ? LIST_STALLED_REASON : STALLED_REASON,
    );
  },
});

export const exportJobKinds = [assembleExport, expireExport, exportDeadline];
