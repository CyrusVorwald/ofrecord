import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/exports";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { requestProjectPackages } from "../audit-package/index.ts";
import { signedFile } from "../documents/files.ts";
import { databaseCode, notFound, notPermitted, refused } from "../errors.ts";
import { exportChanged } from "../events.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { asSystem } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import {
  assembleExport,
  EXPORT_DEADLINE_MS,
  exportDeadline,
  holdsPackages,
  isListExport,
  PACKAGES_LEFT_OUT,
  readsList,
} from "./assemble.ts";
import type { ReadScope } from "./list-files.ts";

/** An export's columns, as `ExportRow` answers them. */
export const exportColumns = sql`id, kind, filters, status, failure_reason, as_of, counts, left_out, size_bytes::float8 AS size_bytes, sha256, ready_at, expires_at, created_by_actor_id AS requested_by_actor_id, created_at, filename`;

/** An export as read: its instants as the database answers them, answered as their ISO text. */
type Stored = z.input<typeof contracts.ExportRow>;

const exportRow = (ctx: OperationContext, id: string) =>
  one<Stored>(ctx.tx, sql`SELECT ${exportColumns} FROM exports WHERE id = ${id}`);

/**
 * Asks for the whole organization (wave 7, SET-X6): the request is recorded before anything is
 * read, then each project the requester reads whole gets its cases as audit packages of at most 100,
 * made now under the requester's own session, so a package holds only what they read; a project
 * they may not read whole is left out and named. The assembly waits for the last package.
 */
const exportOrganization = implement(contracts.exportOrganization, {
  scope: "organization",
  async handler(ctx, input) {
    const id = uuidv7();
    const include = input.include_file_content ?? true;
    try {
      await ctx.tx.transaction((sp) =>
        sp.execute(
          sql`INSERT INTO exports (id, organization_id, kind, filters, as_of, status, created_at, created_by_actor_id)
              VALUES (${id}, ${ctx.session.organizationId}, 'organization', ${jsonb({ include_file_content: include })}, ${ctx.now}, 'building', ${ctx.now}, ${ctx.actor.id})`,
        ),
      );
    } catch (error) {
      if (databaseCode(error) !== "23505") throw error;
      throw refused({
        code: "export-in-progress",
        message: "An organization export is already being built. You are emailed when it is ready.",
      });
    }
    ctx.emit([exportChanged(id, "building")]);
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "organization.exported",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "export",
      subjectId: id,
      detail: { export_id: id, include_file_content: include },
    });
    const projects = await rows<{ id: string; name: string }>(
      ctx.tx,
      sql`SELECT id, name FROM projects ORDER BY slug COLLATE "C"`,
    );
    const leftOut: { what: string; why: string }[] = [];
    let packages = 0;
    for (const project of projects) {
      if (!holdsPackages(ctx.permissions, project.id)) {
        leftOut.push({ what: `The cases of ${project.name}`, why: PACKAGES_LEFT_OUT });
        continue;
      }
      packages += await requestProjectPackages(ctx, {
        projectId: project.id,
        includeFileContent: include,
        exportId: id,
      });
    }
    await ctx.tx.execute(
      sql`UPDATE exports SET left_out = ${jsonb(leftOut)}, counts = ${jsonb({ packages })} WHERE id = ${id}`,
    );
    // A stalled export is failed after a day, so it never holds the one export at a time open.
    await exportDeadline.enqueue(
      ctx.tx,
      scopeOf(ctx),
      { export_id: id },
      { runAt: new Date(ctx.now.getTime() + EXPORT_DEADLINE_MS) },
    );
    // With no package to wait for, the assembly runs at once.
    if (packages === 0) await assembleExport.enqueue(ctx.tx, scopeOf(ctx), { export_id: id });
    const row = await exportRow(ctx, id);
    if (!row) throw notFound("The export could not be read back.");
    return row;
  },
});

const listExports = implement(contracts.listExports, {
  scope: "organization",
  handler: (ctx, input) =>
    pagedRowsBy<Stored>(
      ctx.tx,
      input,
      { name: `${contracts.listExports.name}:desc`, direction: "desc", keys: [idKey(sql`id`)] },
      (p) => sql`SELECT ${exportColumns} FROM exports WHERE ${p.after} ${p.tail}`,
    ),
});

/**
 * Whether the caller may read an export: an auditor, any; a list export's requester, their own
 * while they still read what it holds (wave 7, RL-1; second review S1). Anyone else holding its
 * link is told they cannot open it, never that there is no such export (clarity critique, lists).
 */
async function readable(ctx: OperationContext, id: string) {
  const row = await one<Stored & { created_by_actor_id: string; read_scope: ReadScope | null }>(
    ctx.tx,
    sql`SELECT ${exportColumns}, created_by_actor_id, read_scope FROM exports WHERE id = ${id}`,
  );
  // One its reader may not see is there all the same: said as not theirs, which tells someone
  // holding its link only that it exists, never what it holds.
  if (!row) return (await existsAtAll(ctx, id)) ? notYours() : null;
  const { read_scope: _s, ...answered } = row;
  if (ctx.permissions.organization.has("org.audit.read")) return answered;
  if (row.created_by_actor_id !== ctx.actor.id || !isListExport(row.kind)) return notYours();
  // Their own: told why it is no longer theirs, which says nothing they did not ask for.
  if (!(await stillHolds(ctx, row))) throw notFound(NO_LONGER_READ);
  return answered;
}

/**
 * Whether a list export's requester still reads what its file holds: its projects as their
 * permissions say (`readsList`), and for a list of their own cases, each of those cases as the
 * database shows them now, a case reassigned away from them no longer theirs (re-check R3-N4).
 */
async function stillHolds(
  ctx: OperationContext,
  row: { filters: Record<string, unknown>; read_scope: ReadScope | null },
) {
  if (!readsList(ctx.permissions, row)) return false;
  const ids = row.read_scope?.case_ids;
  if (!ids?.length) return true;
  const seen = await one<{ n: number }>(
    ctx.tx,
    sql`SELECT count(*)::int AS n FROM cases WHERE id = ANY(${uuidArray(ids)})`,
  );
  return seen?.n === ids.length;
}

/**
 * Whether the caller still holds what each project an organization export's file holds packages of
 * needs: those its build kept (`read_scope`), not those it left out (eow-c review 3).
 */
const holdsItsPackages = (ctx: OperationContext, scope: ReadScope | null) =>
  (scope?.project_ids ?? []).every((id) => holdsPackages(ctx.permissions, id));

/** What someone opening an export that is not theirs, and who reads no audit log, is told. */
const notYours = (): never => {
  throw notPermitted("Only the person who asked for this export can open it.");
};

/** Whether an export by this id is in the caller's Organization, whoever may read it. */
const existsAtAll = (ctx: OperationContext, id: string) =>
  asSystem(ctx.tx, ctx.session, async (tx) =>
    Boolean(await one<{ x: number }>(tx, sql`SELECT 1 AS x FROM exports WHERE id = ${id}`)),
  );

/** What a requester who no longer reads what their export holds is told. */
const NO_LONGER_READ =
  "You no longer read or may export everything this export holds, so it is no longer yours to download.";

const getExport = implement(contracts.getExport, {
  scope: "organization",
  async handler(ctx, input) {
    const row = await readable(ctx, input.export_id);
    if (!row) throw notFound("That export was not found.");
    const { created_by_actor_id: _by, ...exported } = row;
    return exported;
  },
});

/**
 * A download by the person who asked for the export, while it is ready (wave 7): recorded, then
 * the link signed; the file is read by its requester alone, whom row-level security holds to it.
 */
const downloadExport = implement(contracts.downloadExport, {
  scope: "own",
  async handler(ctx, input) {
    const row = await one<{
      status: string;
      kind: string;
      filters: Record<string, unknown>;
      read_scope: ReadScope | null;
      file_id: string | null;
      created_by_actor_id: string;
    }>(
      ctx.tx,
      sql`SELECT status, kind, filters, read_scope, file_id, created_by_actor_id FROM exports WHERE id = ${input.export_id}`,
    );
    if (!row) throw notFound("That export was not found.");
    if (row.created_by_actor_id !== ctx.actor.id)
      throw notFound("Only the person who asked for an export downloads it.");
    // Their access is read again now: a list's while they read what its file holds, any other's
    // while they read the audit log (wave 7, RL-1; second review S1).
    const still = isListExport(row.kind)
      ? await stillHolds(ctx, row)
      : ctx.permissions.organization.has("org.audit.read");
    if (!still)
      throw notFound(isListExport(row.kind) ? NO_LONGER_READ : "That export was not found.");
    // An organization export's packages leave with it: their projects are read again (eow-c C17).
    if (row.kind === "organization" && !holdsItsPackages(ctx, row.read_scope))
      throw notFound(NO_LONGER_READ);
    if (row.status !== "ready" || !row.file_id)
      throw refused({
        code: "export-not-ready",
        message:
          row.status === "expired"
            ? "This export expired and its file was removed. Ask for a new one."
            : "This export is not ready to download.",
      });
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "export.downloaded",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "export",
      subjectId: input.export_id,
    });
    // Row-level security shows the file to its requester alone (policies.ts, fileReaders).
    const signed = await signedFile(ctx, row.file_id);
    if (!signed) throw notFound("The export's file could not be read.");
    return {
      download_url: signed.url,
      download_url_expires_at: signed.expiresAt.toISOString(),
    };
  },
});

export const exportOperations = [exportOrganization, listExports, getExport, downloadExport];
