import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/exports";
import type { listExportKinds } from "@ofrecord/schemas/lists";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { audit } from "../audit/log.ts";
import { readCaseList } from "../cases/reads.ts";
import { databaseCode, notFound, notPermitted, refused } from "../errors.ts";
import { exportChanged } from "../events.ts";
import { limitListExports } from "../limiter.ts";
import { refusedFor } from "../permissions.ts";
import { readRecordList, recordListProjects } from "../records/index.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { RUN_AGAIN } from "../registry/idempotency.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { jsonb, uuidArray } from "../sql.ts";
import { assembleExport, exportDeadline, LIST_EXPORT_DEADLINE_MS, readsList } from "./assemble.ts";
import { exportLimits, tooManyRows } from "./limits.ts";
import {
  type CaseListInput,
  caseListCsv,
  listFileName,
  type RecordListInput,
  recordListCsv,
  type Written,
  written,
} from "./list-files.ts";
import { exportColumns } from "./operations.ts";

/**
 * A list as CSV (wave 7, RL-1; export-standard.md): one press, and the server chooses how by the
 * list's size, as Attio's view export and Linear's at once do. A read of one row counts the list
 * (re-check R3-N7): up to `LIST_EXPORT_SYNC_ROWS` the file is answered at once, its rows read in
 * one statement so none is skipped or written twice (review S1), though its values and their
 * names are read in statements of their own; a longer list, up to `LIST_EXPORT_ROWS_MAX`, becomes
 * an export the Exports job builds as its requester, in one snapshot and a page at a time (second
 * review B1), as the list stands when it is built, which the export says with the request's count
 * beside the file's (second review N3, re-check R3-S2; the list read as of the request instead is
 * measured superlinear for cases, DECISIONS.md), which they download from the toast that follows
 * it, their Inbox, or its email's link; a longer one still is refused before anything is recorded,
 * never cut short. Each is recorded in the audit log with how it was delivered.
 */

type Noun = { one: string; many: string };
const cases: Noun = { one: "case", many: "cases" };

/** What a list too long to export is told, before anything is recorded. */
const tooLarge = (noun: Noun) =>
  refused({
    code: "export-too-large",
    message: tooManyRows(noun.many),
  });

/** What the file and its export say the list is: the View's name, else the list's own. */
interface Named {
  kind: (typeof listExportKinds)[number];
  listName: string;
  noun: Noun;
  filename: string;
  /** The audit row's kind, what it is about, and its details beside the count. */
  audited: {
    kind: "cases.exported" | "records.exported";
    subject: { kind: "project" | "object"; id: string };
    detail: Record<string, unknown>;
  };
  /**
   * The projects whose rows the export leaves out, since the requester may not export from them,
   * each named with why, as the organization export names them (review S2).
   */
  leftOut?: { projects: string[]; named: { what: string; why: string }[] };
  /** What the background build reads again: the list's input, the columns, the selection. */
  filters: Record<string, unknown>;
}

/** The filters an export was made with, as its audit row keeps them: what was set, nothing else. */
function listedFilter(input: Record<string, unknown>) {
  const { project_id: _p, object_id: _o, columns: _c, ...rest } = input;
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
}

/**
 * Answers the file at once or asks for its export: counted first, refused past the ceiling, built
 * here up to the threshold, else recorded as an export for the job, one at a time per person, its
 * request's count kept beside the file's.
 */
async function exportList(
  ctx: OperationContext,
  named: Named,
  counted: () => Promise<number>,
  csv: (file: Written) => AsyncGenerator<string>,
): Promise<z.input<typeof contracts.exportCases.output>> {
  // Counted first by a read of one row, so a long list's request builds none of it (re-check R3-N7).
  const count = await counted();
  if (count > exportLimits.rows) throw tooLarge(named.noun);
  const record = (delivery: "file" | "background", n: number, more: Record<string, unknown>) =>
    audit(ctx.tx, scopeOf(ctx), {
      kind: named.audited.kind,
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: named.audited.subject.kind,
      subjectId: named.audited.subject.id,
      detail: {
        ...named.audited.detail,
        list: named.listName,
        delivery,
        count: n,
        ...(named.leftOut?.named.length ? { left_out: named.leftOut.named } : {}),
        ...more,
      },
    });
  if (count <= exportLimits.syncRows) {
    const file = written();
    const chunks: string[] = [];
    for await (const chunk of csv(file)) chunks.push(chunk);
    // A records list may hold rows of several projects: each is one the caller may export.
    if (!readsList(ctx.permissions, { filters: named.filters, read_scope: file.scope }))
      throw notPermitted(refusedFor["project.export"]);
    await record("file", file.count, { columns: file.columns });
    return {
      delivery: "file",
      filename: named.filename,
      csv: chunks.join(""),
      count: file.count,
      left_out: named.leftOut?.named ?? [],
    };
  }
  const id = uuidv7();
  try {
    await ctx.tx.transaction((sp) =>
      sp.execute(
        sql`INSERT INTO exports (id, organization_id, kind, filters, as_of, status, filename, counts, left_out, created_at, created_by_actor_id)
            VALUES (${id}, ${ctx.session.organizationId}, ${named.kind}, ${jsonb({ ...named.filters, requested: count, ...(named.leftOut ? { left_out_projects: named.leftOut.projects, left_out: named.leftOut.named } : {}) })}, ${ctx.now}, 'queued',
                    ${named.filename}, ${jsonb({ [named.kind === "case_list" ? "cases" : "records"]: count })}, ${jsonb(named.leftOut?.named ?? [])}, ${ctx.now}, ${ctx.actor.id})`,
      ),
    );
  } catch (error) {
    if (databaseCode(error) !== "23505") throw error;
    const building = await one<{ list_name: string | null }>(
      ctx.tx,
      sql`SELECT filters->>'list_name' AS list_name FROM exports
           WHERE created_by_actor_id = ${ctx.actor.id} AND kind IN ('case_list', 'record_list')
             AND status IN ('queued', 'building')`,
    );
    throw refused({
      code: "export-in-progress",
      message: `Your export of ${building?.list_name ?? "a list"} is still being built. You are told when it is ready.`,
    });
  }
  ctx.emit([exportChanged(id, "queued")]);
  await record("background", count, { export_id: id });
  await assembleExport.enqueue(ctx.tx, scopeOf(ctx), { export_id: id });
  // An export the worker never reaches is failed in time, so the one at a time is freed (N5).
  await exportDeadline.enqueue(
    ctx.tx,
    scopeOf(ctx),
    { export_id: id },
    { runAt: new Date(ctx.now.getTime() + LIST_EXPORT_DEADLINE_MS) },
  );
  const row = await one<z.input<typeof contracts.ExportRow>>(
    ctx.tx,
    sql`SELECT ${exportColumns} FROM exports WHERE id = ${id}`,
  );
  if (!row) throw notFound("The export could not be read back.");
  return { delivery: "background", export: row, count };
}

/** A file answered at once is never kept for a replay, which runs again (review S2). */
const storedAnswer = (answer: z.output<typeof contracts.exportCases.output>) =>
  answer.delivery === "file" ? RUN_AGAIN : answer;

const exportCases = implement(contracts.exportCases, {
  scope: "project",
  storedAnswer,
  async handler(ctx, { list_name, case_ids, ...input }) {
    limitListExports(ctx);
    const list = input as CaseListInput;
    const project = await one<{ slug: string; name: string }>(
      ctx.tx,
      sql`SELECT slug, name FROM projects WHERE id = ${list.project_id}`,
    );
    const listName = list_name ?? "Cases";
    return exportList(
      ctx,
      {
        kind: "case_list",
        listName,
        noun: cases,
        filename: listFileName([project?.slug, listName], ctx.now),
        audited: {
          kind: "cases.exported",
          subject: { kind: "project", id: list.project_id },
          detail: {
            project_id: list.project_id,
            filter: listedFilter(list),
            ...(case_ids ? { selected: case_ids.length } : {}),
          },
        },
        filters: {
          list_name: listName,
          noun: cases,
          input: list,
          ...(case_ids ? { only: case_ids } : {}),
        },
      },
      async () =>
        (
          await readCaseList(
            ctx,
            { ...list, columns: undefined, limit: 1, cursor: undefined },
            case_ids,
          )
        ).total ?? 0,
      (file) =>
        caseListCsv(ctx, list, { only: case_ids, size: contracts.LIST_EXPORT_SYNC_ROWS }, file),
    );
  },
});

const exportRecords = implement(contracts.exportRecords, {
  scope: "handler",
  storedAnswer,
  async handler(ctx, { list_name, columns, record_ids, ...input }) {
    limitListExports(ctx);
    const list = input as RecordListInput;
    // In the project the list is read in, else anywhere: every member reads an organization's
    // records of no project, so exporting them needs only that one may export.
    if (list.project_id) ctx.permissions.require("project.export", list.project_id);
    else if (!ctx.permissions.holdsAnywhere("project.export"))
      throw notPermitted(refusedFor["project.export"]);
    const object = await one<{ name: string; plural_name: string; project_slug: string | null }>(
      ctx.tx,
      sql`SELECT o.name, o.plural_name, p.slug AS project_slug
            FROM objects o LEFT JOIN projects p ON p.id = ${list.project_id ?? null}::uuid
           WHERE o.id = ${list.object_id}`,
    );
    if (!object) throw notFound("That object was not found.");
    const noun = { one: object.name.toLowerCase(), many: object.plural_name.toLowerCase() };
    const leftOut = await notExported(ctx, await recordListProjects(ctx, list, record_ids), noun);
    const listName = list_name ?? object.plural_name;
    return exportList(
      ctx,
      {
        kind: "record_list",
        listName,
        noun,
        filename: listFileName([object.project_slug, listName], ctx.now),
        audited: {
          kind: "records.exported",
          subject: { kind: "object", id: list.object_id },
          detail: {
            ...(list.project_id ? { project_id: list.project_id } : {}),
            object_id: list.object_id,
            object_name: object.name,
            object_plural: object.plural_name,
            filter: listedFilter(list),
            ...(record_ids ? { selected: record_ids.length } : {}),
          },
        },
        leftOut,
        filters: {
          list_name: listName,
          noun,
          object_plural: object.plural_name,
          input: list,
          ...(columns ? { columns } : {}),
          ...(record_ids ? { only: record_ids } : {}),
        },
      },
      async () =>
        (
          await readRecordList(
            ctx,
            { ...list, limit: 1, cursor: undefined },
            record_ids,
            leftOut.projects,
          )
        ).total ?? 0,
      (file) =>
        recordListCsv(
          ctx,
          list,
          {
            columns,
            only: record_ids,
            leftOut: leftOut.projects,
            size: contracts.LIST_EXPORT_SYNC_ROWS,
          },
          file,
        ),
    );
  },
});

/**
 * The projects of a records list whose rows its requester may not export (review S2): left out of
 * the file and named, as the organization export leaves out a project, decided when it is asked for.
 */
async function notExported(ctx: OperationContext, projects: string[], noun: Noun) {
  const out = projects.filter((id) => !ctx.permissions.project(id).has("project.export"));
  const names = out.length
    ? await rows<{ id: string; name: string }>(
        ctx.tx,
        sql`SELECT id, name FROM projects WHERE id = ANY(${uuidArray(out)}) ORDER BY name`,
      )
    : [];
  return {
    projects: out,
    named: names.map((p) => ({
      what: `The ${noun.many} of ${p.name}`,
      why: "Your role does not let you export from this project.",
    })),
  };
}

export const listExportOperations = [exportCases, exportRecords];
