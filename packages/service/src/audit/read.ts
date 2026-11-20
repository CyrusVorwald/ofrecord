import { auditText, caseLabel } from "@ofrecord/engine";
import type { Channel } from "@ofrecord/schemas";
import { UUID } from "@ofrecord/schemas/uuid";
import { type SQL, sql } from "drizzle-orm";

/** What the audit log is filtered by (`list-audit-events`, `export-audit-log`; wave 7, SA-3). */
export interface AuditFilter {
  kind?: string | undefined;
  from?: Date | undefined;
  until?: Date | undefined;
  actor_id?: string | undefined;
  affected_actor_id?: string | undefined;
  about_actor_id?: string | undefined;
  own?: boolean | undefined;
  q?: string | undefined;
}

/** A filter as it is recorded with a read or an export: what was asked, instants as ISO text. */
export const recordedFilter = (f: AuditFilter): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(f)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]),
  );

/** The whole of a detail field is a UUID, by the one rule the contracts read (`UUID`). */
const WHOLE_UUID = `^${UUID}$`;
/** A uuid in the detail, or null when the field holds anything else, so a cast never fails. */
const detailId = (field: string) =>
  sql`CASE WHEN e.detail->>${field} ~ ${WHOLE_UUID} THEN (e.detail->>${field})::uuid END`;

/**
 * The events and the names their sentences need, under the reader's own row-level security: who
 * acted and whom it was done to by their names, a grant's role and project, and a project or app
 * an event is about. The filter's words match the kind, those names, and the detail, as typed.
 */
export const auditFrom = (f: AuditFilter): { from: SQL; where: SQL } => {
  const q = f.q ? `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  return {
    from: sql`audit_events e
      LEFT JOIN actors ac ON ac.id = e.actor_id
      LEFT JOIN actors af ON af.id = e.affected_actor_id
      LEFT JOIN roles r ON r.id = ${detailId("role_id")}
      LEFT JOIN roles fr ON fr.id = ${detailId("from_role_id")}
      LEFT JOIN projects p ON p.id = COALESCE(${detailId("project_id")}, CASE WHEN e.subject_kind = 'project' THEN e.subject_id END)
      LEFT JOIN installations i ON e.subject_kind = 'installation' AND i.id = e.subject_id
      LEFT JOIN cases sc ON e.subject_kind = 'case' AND sc.id = e.subject_id`,
    where: sql`(${f.kind ?? null}::text IS NULL OR e.kind = ${f.kind ?? null}::text)
      AND (${f.from ?? null}::timestamptz IS NULL OR e.occurred_at >= ${f.from ?? null}::timestamptz)
      AND (${f.until ?? null}::timestamptz IS NULL OR e.occurred_at < ${f.until ?? null}::timestamptz)
      AND (${f.actor_id ?? null}::uuid IS NULL OR e.actor_id = ${f.actor_id ?? null}::uuid)
      AND (${f.affected_actor_id ?? null}::uuid IS NULL OR e.affected_actor_id = ${f.affected_actor_id ?? null}::uuid)
      AND (${f.about_actor_id ?? null}::uuid IS NULL OR e.affected_actor_id = ${f.about_actor_id ?? null}::uuid
           OR (e.actor_id = ${f.about_actor_id ?? null}::uuid AND e.kind = 'profile.renamed'))
      AND (${f.own === true} = false OR e.affected_actor_id = e.actor_id)
      AND (${q}::text IS NULL OR e.kind ILIKE ${q} OR ac.display_name ILIKE ${q} OR af.display_name ILIKE ${q} OR (e.kind <> 'audit_log.read' AND e.detail::text ILIKE ${q}))`,
  };
};

/** The columns a listed event is read with. */
export const auditColumns = sql`e.id, e.kind, e.actor_id, e.channel, e.subject_kind, e.subject_id, e.affected_actor_id, e.detail, e.occurred_at,
  ac.display_name AS actor_name, af.display_name AS affected_name, r.name AS role_name, fr.name AS from_role_name, p.name AS project_name, i.name AS app_name,
  COALESCE(p.id, sc.project_id) AS subject_project_id, sc.number AS case_number`;

export interface ReadEvent {
  id: string;
  kind: string;
  actor_id: string | null;
  channel: Channel;
  subject_kind: string | null;
  subject_id: string | null;
  affected_actor_id: string | null;
  detail: Record<string, unknown>;
  /** A Date as read; answered as its instant. */
  occurred_at: string;
  actor_name: string | null;
  affected_name: string | null;
  role_name: string | null;
  /** A role change's role before it. */
  from_role_name: string | null;
  project_name: string | null;
  app_name: string | null;
  /** The Project the event's subject lies in, where the reader may read it (wave 7, SA-3). */
  subject_project_id: string | null;
  /** A case subject's number, where the reader may read the case. */
  case_number: number | null;
}

/** The event's sentence, from the names read with it. */
export const textOf = (e: ReadEvent): string =>
  auditText(e.kind, e.detail, {
    affected: e.affected_name ?? undefined,
    role: e.role_name ?? undefined,
    fromRole: e.from_role_name ?? undefined,
    project: e.project_name ?? undefined,
    subject: e.app_name ?? e.project_name ?? undefined,
  });

/**
 * What an event is about by name, for its On what (wave 7, final review SA-3): a case by its
 * label, an app or a project by its name; null where the kind alone says it, or the reader may
 * not read the subject.
 */
const subjectName = (e: ReadEvent): string | null => {
  if (e.subject_kind === "case") return e.case_number === null ? null : caseLabel(e.case_number);
  if (e.subject_kind === "installation") return e.app_name;
  if (e.subject_kind === "project") return e.project_name;
  return null;
};

/** An event as `list-audit-events` answers it: its row, without the names, and its sentence. */
export function listed(e: ReadEvent) {
  const {
    actor_name,
    affected_name,
    role_name,
    project_name,
    app_name,
    subject_project_id,
    case_number,
    ...row
  } = e;
  return { ...row, project_id: subject_project_id, subject_name: subjectName(e), text: textOf(e) };
}
