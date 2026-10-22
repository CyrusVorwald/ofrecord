import { uuidv7 } from "@ofrecord/db/ids";
import { MAX_PACKAGE_CASES } from "@ofrecord/schemas/contracts/audit";
import * as contracts from "@ofrecord/schemas/contracts/exports";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { requestPackage } from "../audit-package/index.ts";
import type { PackageCase } from "../audit-package/selection.ts";
import { signedFile } from "../documents/files.ts";
import { databaseCode, notFound, refused } from "../errors.ts";
import { idKey, pagedRowsBy } from "../pagination.ts";
import { readAllCases } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { assembleExport, EXPORT_DEADLINE_MS, exportDeadline } from "./assemble.ts";

/** An export's columns, as `ExportRow` answers them. */
const columns = sql`id, kind, filters, status, failure_reason, as_of, counts, left_out, size_bytes::float8 AS size_bytes, sha256, ready_at, expires_at, created_by_actor_id AS requested_by_actor_id, created_at`;

/** An export as read: its instants as the database answers them, answered as their ISO text. */
type Stored = z.input<typeof contracts.ExportRow>;

const exportRow = (ctx: OperationContext, id: string) =>
  one<Stored>(ctx.tx, sql`SELECT ${columns} FROM exports WHERE id = ${id}`);

/** What a project's packages need of the requester: every case read, and packages generated. */
const PACKAGE_NEEDS = ["project.read", readAllCases, "project.audit_package.generate"] as const;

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
      const held = ctx.permissions.project(project.id);
      if (!PACKAGE_NEEDS.every((p) => held.has(p))) {
        leftOut.push({
          what: `The cases of ${project.name}`,
          why: "You may not read every case of this project or generate its audit packages.",
        });
        continue;
      }
      const cases = await rows<PackageCase>(
        ctx.tx,
        sql`SELECT id, number, started_at FROM cases WHERE project_id = ${project.id} ORDER BY number`,
      );
      for (let at = 0; at < cases.length; at += MAX_PACKAGE_CASES) {
        await requestPackage(
          ctx,
          { project_id: project.id, as_of: ctx.now, include_file_content: include },
          cases.slice(at, at + MAX_PACKAGE_CASES),
          null,
          id,
        );
        packages += 1;
      }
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
      (p) => sql`SELECT ${columns} FROM exports WHERE ${p.after} ${p.tail}`,
    ),
});

const getExport = implement(contracts.getExport, {
  scope: "organization",
  async handler(ctx, input) {
    const row = await exportRow(ctx, input.export_id);
    if (!row) throw notFound("That export was not found.");
    return row;
  },
});

/**
 * A download by the person who asked for the export, while it is ready (wave 7): recorded, then
 * the link signed; the file is read by its requester alone, whom row-level security holds to it.
 */
const downloadExport = implement(contracts.downloadExport, {
  scope: "organization",
  async handler(ctx, input) {
    const row = await one<{ status: string; file_id: string | null; created_by_actor_id: string }>(
      ctx.tx,
      sql`SELECT status, file_id, created_by_actor_id FROM exports WHERE id = ${input.export_id}`,
    );
    if (!row) throw notFound("That export was not found.");
    if (row.created_by_actor_id !== ctx.actor.id)
      throw notFound("Only the person who asked for an export downloads it.");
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
