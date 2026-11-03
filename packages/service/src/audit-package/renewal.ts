import { X509Certificate } from "node:crypto";
import type { Db } from "@ofrecord/db";
import { uuidv7 } from "@ofrecord/db/ids";
import { jobFailure } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { putReserved, storeReserved } from "../documents/stored.ts";
import { sha256Hex } from "../hash.ts";
import { enqueueOncePerDay } from "../jobs/daily.ts";
import { defineJobKind } from "../jobs/define.ts";
import type { WorkerView } from "../jobs/kind.ts";
import { enqueueAll, PRIORITY } from "../jobs/queue.ts";
import type { OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, withSession } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { readAll } from "./files.ts";
import { type ArchiveStamp, renewArchive } from "./seal.ts";

/**
 * Archive timestamps, renewed (PAdES B-LTA; docs/audit-package.md, The seal): a package is kept for
 * years past any certificate's life, so before the authority certificate of its PDF's last document
 * timestamp ends, the PDF is extended with that timestamp's validation data and a new document
 * timestamp, as pyHanko's `async_update_archival_timestamp_chain` extends one. The package itself is
 * never changed, since its manifest signs the PDF's hash: each renewal is a copy of the PDF that
 * begins with the package's own byte for byte, stored as a File of its own.
 */
const RENEW_AUDIT_PACKAGE_JOB = "renew-audit-package";

/**
 * How long before the last timestamp's signer certificate ends its renewal comes: half a year, so
 * an authority away for weeks, or a renewal that fails and is raised, still leaves time.
 */
const RENEW_BEFORE_MS = 180 * 86_400_000;

const renewalKey = (p: { audit_package_id: string; sequence: number }) =>
  `${RENEW_AUDIT_PACKAGE_JOB}:${p.audit_package_id}:${p.sequence}`;

/** When a timestamp's signer certificate ends, the moment it must be renewed before. */
const signerEnds = (chain: readonly Uint8Array[]): Date => {
  const [signer] = chain;
  if (!signer) throw new Error("An archive timestamp names no signer.");
  return new X509Certificate(signer).validToDate;
};

/** Records an archive timestamp of a package: 0 the one its PDF was sealed with, then each renewal. */
export async function recordArchive(
  ctx: OperationContext,
  input: {
    projectId: string;
    auditPackageId: string;
    sequence: number;
    /** The PDF that ends with it: the package's own for 0, a renewed copy after. */
    fileId: string;
    archive: ArchiveStamp;
  },
): Promise<void> {
  const chain = input.archive.chain.map((c) => Buffer.from(c).toString("base64"));
  await ctx.tx.execute(
    sql`INSERT INTO audit_package_renewals (id, organization_id, project_id, audit_package_id, sequence, file_id, timestamped_at, valid_until, authority, chain, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.projectId}, ${input.auditPackageId}, ${input.sequence}, ${input.fileId},
                ${input.archive.at}, ${signerEnds(input.archive.chain)}, ${input.archive.authority}, ${textArray(chain)}, ${ctx.actor.id})`,
  );
}

interface Latest {
  sequence: number;
  project_id: string;
  authority: string;
  timestamped_at: Date;
  chain: string[];
  /** Where the PDF that ends with it is stored: the package's own for 0, the renewed copy after. */
  storage_key: string;
  /** That PDF's SHA-256 as recorded when it was stored, which its bytes must still match. */
  sha256: string;
  /** The package's Case, for one Case's package; null for one of several. */
  case_id: string | null;
}

/** A package's last archive timestamp, with where the PDF that ends with it is stored. */
const latestArchive = (ctx: OperationContext, auditPackageId: string) =>
  one<Latest>(
    ctx.tx,
    sql`SELECT r.sequence, r.project_id, r.authority, r.timestamped_at, r.chain, f.storage_key, f.sha256, p.case_id
          FROM audit_package_renewals r
          JOIN audit_packages p ON p.id = r.audit_package_id
          JOIN files f ON f.id = r.file_id
         WHERE r.audit_package_id = ${auditPackageId}
         ORDER BY r.sequence DESC LIMIT 1`,
  );

/** Renews one package's archive timestamp, if the one due is still its last. */
async function renew(worker: WorkerView, payload: { audit_package_id: string; sequence: number }) {
  const read = await worker.transaction(async (ctx) => {
    const latest = await latestArchive(ctx, payload.audit_package_id);
    if (latest?.sequence !== payload.sequence) return null;
    return { latest, storage: ctx.ports.storage, timestamps: ctx.ports.timestamps ?? null };
  });
  if (!read) return;
  if (!read.timestamps)
    throw new Error(
      "The profile names no timestamp authority to renew the archive timestamp with.",
    );
  const { latest } = read;
  const stored = await read.storage.read(latest.storage_key);
  if (!stored) throw new Error("The stored PDF to renew is missing.");
  const pdf = await readAll(stored);
  // A stored object overwritten or restored from the wrong version is never renewed (review S1).
  if (sha256Hex(pdf) !== latest.sha256)
    throw new Error("The stored PDF to renew does not match its record.");
  const renewed = await renewArchive(
    pdf,
    {
      at: latest.timestamped_at,
      authority: latest.authority,
      chain: latest.chain.map((c) => new Uint8Array(Buffer.from(c, "base64"))),
    },
    read.timestamps,
  );
  if (!renewed.archive) throw new Error("The renewal made no archive timestamp.");
  const archive = renewed.archive;
  const reserved = await putReserved(worker.transaction, read.storage, renewed.pdf, {
    projectId: latest.project_id,
    contentType: "application/pdf",
  });
  await worker.transaction(async (ctx) => {
    const again = await latestArchive(ctx, payload.audit_package_id);
    // Another run renewed it meanwhile; the sweep removes these bytes.
    if (again?.sequence !== payload.sequence) return;
    const file = await storeReserved(ctx, reserved, renewed.pdf, {
      originalName: `audit-package-archive-${payload.sequence + 1}.pdf`,
    });
    await recordArchive(ctx, {
      projectId: latest.project_id,
      auditPackageId: payload.audit_package_id,
      sequence: payload.sequence + 1,
      fileId: file.id,
      archive,
    });
    const detail = {
      audit_package_id: payload.audit_package_id,
      sequence: payload.sequence + 1,
      file_id: file.id,
      file_sha256: file.sha256,
      timestamped_at: archive.at.toISOString(),
      authority: archive.authority,
    };
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "audit_package.renewed",
      actorId: null,
      channel: "system",
      subjectKind: "audit_package",
      subjectId: payload.audit_package_id,
      detail,
    });
    // An open package page reads its archive again, and a webhook hears the renewal.
    ctx.emit([
      {
        type: "audit_package.renewed",
        subjectId: payload.audit_package_id,
        projectId: latest.project_id,
        ...(latest.case_id ? { caseId: latest.case_id } : {}),
        payload: detail,
      },
    ]);
  });
}

export const renewAuditPackage = defineJobKind({
  name: RENEW_AUDIT_PACKAGE_JOB,
  payload: z.object({ audit_package_id: z.string(), sequence: z.int().min(0) }),
  key: renewalKey,
  // Due half a year before a certificate ends, so no person waits on it: behind the work they do.
  priority: PRIORITY.background,
  maxAttempts: 5,
  leaseSeconds: 300,
  async perform(job, worker) {
    await renew(worker, job.payload);
  },
  /** Raised to the package's requester, as a package that could not be generated is. */
  async failure(ctx, job) {
    const row = await one<{ generated_by_actor_id: string; project_id: string }>(
      ctx.tx,
      sql`SELECT created_by_actor_id AS generated_by_actor_id, project_id FROM audit_packages WHERE id = ${job.payload.audit_package_id}`,
    );
    if (!row) return null;
    return {
      title: jobFailure.name("Archive timestamp", "an audit package"),
      what: "renew the archive timestamp of an audit package before its certificate ends",
      ownerActorIds: [row.generated_by_actor_id],
      projectId: row.project_id,
    };
  },
});

/**
 * Queues the renewal of every package whose last archive timestamp's certificate ends within
 * `RENEW_BEFORE_MS`, at most once a day each by the database's clock, which a job's `created_at`
 * is, so one that keeps failing is raised, not retried each minute. Answers how many it queued;
 * run by the worker's maintenance.
 */
export async function startRenewals(
  db: Db,
  now: Date,
  onError: (error: unknown) => void,
  /** Ends the loop between Organizations once the worker stops (runtime audit R1-15). */
  signal?: AbortSignal,
): Promise<number> {
  const due = await withSession(db, { worker: true }, (tx) =>
    rows<{
      organization_id: string;
      system_actor_id: string;
      audit_package_id: string;
      sequence: number;
    }>(
      tx,
      sql`SELECT latest.organization_id, o.system_actor_id, latest.audit_package_id, latest.sequence
            FROM (SELECT DISTINCT ON (r.audit_package_id) r.organization_id, r.audit_package_id, r.sequence, r.valid_until
                    FROM audit_package_renewals r ORDER BY r.audit_package_id, r.sequence DESC) latest
            JOIN organizations o ON o.id = latest.organization_id
           WHERE latest.valid_until < ${new Date(now.getTime() + RENEW_BEFORE_MS)}
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.organization_id = latest.organization_id
                               AND j.key = ${`${RENEW_AUDIT_PACKAGE_JOB}:`} || latest.audit_package_id || ':' || latest.sequence
                               AND j.created_at > now() - interval '1 day')`,
    ),
  );
  for (const d of due) {
    if (signal?.aborted) break;
    const scope = { organizationId: d.organization_id, actorId: d.system_actor_id, now };
    const payload = { audit_package_id: d.audit_package_id, sequence: d.sequence };
    const key = renewalKey(payload);
    await enqueueOncePerDay(db, scope, key, (tx) =>
      enqueueAll(tx, scope, [{ kind: RENEW_AUDIT_PACKAGE_JOB, payload, key }]),
    ).catch(onError);
  }
  return due.length;
}
