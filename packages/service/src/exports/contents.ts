import { canonical } from "@ofrecord/engine";
import { permissionText } from "@ofrecord/schemas/permission-text";
import { sql } from "drizzle-orm";
import { auditColumns, auditFrom, type ReadEvent, textOf } from "../audit/read.ts";
import { csvFile } from "../audit-package/csv.ts";
import type { ZipEntry } from "../audit-package/zip.ts";
import { exportedMembers } from "../organization/members-export.ts";
import type { EffectivePermissions } from "../permissions.ts";
import { rows, type Tx } from "../session/index.ts";

/** What an export left out, and why. */
export interface LeftOut {
  what: string;
  why: string;
}

/**
 * What no export holds, whoever asks (docs/security.md, Retention): each person's own words and
 * drafts, what a legal hold keeps unread, and every secret. A records officer still exports what a
 * hold covers under the hold.
 */
export const NEVER_EXPORTED: readonly LeftOut[] = [
  {
    what: "Unsent words, Your notes, transcripts not added to a case, and drafts",
    why: "Each is its writer's own until they add or send it.",
  },
  {
    what: "Earlier words a legal hold kept",
    why: "A records officer exports them under the hold.",
  },
  {
    what: "Secrets, tokens, and signing keys",
    why: "No export carries a credential.",
  },
];

const text = (s: string) => new TextEncoder().encode(s);
/** Rows as JSON: instants as their ISO text, as the API answers them. */
const json = (value: unknown) =>
  text(`${canonical(JSON.parse(JSON.stringify(value)) as unknown, 2)}\n`);
const day = (at: Date | null) => at?.toISOString() ?? null;

/** The audit log as CSV, with each event's sentence, oldest first (SA-3). */
export async function auditLogCsv(
  tx: Tx,
  filter: Parameters<typeof auditFrom>[0],
): Promise<{ csv: string; count: number }> {
  const { from, where } = auditFrom(filter);
  const events = await rows<ReadEvent>(
    tx,
    sql`SELECT ${auditColumns} FROM ${from} WHERE ${where} ORDER BY e.id`,
  );
  const csv = csvFile(
    [
      { name: "occurred_at", value: (e: ReadEvent) => new Date(e.occurred_at).toISOString() },
      { name: "who", value: (e) => e.actor_name ?? (e.actor_id ? "Someone" : "OfRecord") },
      { name: "what", value: (e) => textOf(e) },
      { name: "kind", value: (e) => e.kind },
      { name: "affected", value: (e) => e.affected_name },
      {
        name: "own_item",
        value: (e) => e.affected_actor_id !== null && e.affected_actor_id === e.actor_id,
      },
      { name: "channel", value: (e) => e.channel },
      { name: "subject_kind", value: (e) => e.subject_kind },
      { name: "subject_id", value: (e) => e.subject_id },
      { name: "actor_id", value: (e) => e.actor_id },
      { name: "affected_actor_id", value: (e) => e.affected_actor_id },
      { name: "detail", value: (e) => canonical(e.detail) },
      { name: "event_id", value: (e) => e.id },
    ],
    events,
  );
  return { csv, count: events.length };
}

interface Role {
  id: string;
  name: string;
  permissions: string[];
}

/**
 * The organization's own files, read under the requester's session (wave 7, SET-X6): what they
 * read through the API, each in a fixed order, so the same records give the same bytes. A part
 * the requester may not read whole is left out and named.
 */
export async function organizationFiles(
  tx: Tx,
  input: { asOf: Date; permissions: EffectivePermissions; everyProject: boolean },
): Promise<{ entries: ZipEntry[]; counts: Record<string, number>; leftOut: LeftOut[] }> {
  const counts: Record<string, number> = {};
  const leftOut: LeftOut[] = [];
  const entries: ZipEntry[] = [];
  const org = await rows<Record<string, unknown>>(
    tx,
    sql`SELECT o.id, o.name, o.slug, o.created_at, s.checks_ceiling, s.calendar_time_zone, s.calendar_working_days,
               s.calendar_holidays, s.calendar_closed_days, s.reminder_first_after_days, s.reminder_every_days,
               s.reminder_warn_before_days, s.reminder_max, s.meeting_capture, s.assistant_enabled, s.teams_tenant_id, s.case_mailbox
          FROM organizations o LEFT JOIN organization_settings s ON s.organization_id = o.id
         WHERE o.id = (SELECT session_organization_id())`,
  );
  entries.push({ path: "organization.json", data: json(org[0] ?? {}) });

  const members = await exportedMembers(tx, input.asOf, {});
  counts.members = members.count;
  entries.push({ path: "members.csv", data: text(members.csv) });

  const roles = await rows<Role>(
    tx,
    sql`SELECT id, name, permissions FROM roles ORDER BY name, id`,
  );
  counts.roles = roles.length;
  entries.push({
    path: "roles.csv",
    data: text(
      csvFile(
        [
          { name: "name", value: (r: Role) => r.name },
          { name: "permissions", value: (r) => r.permissions },
          {
            name: "what_it_allows",
            value: (r) =>
              r.permissions.map((p) => permissionText[p as keyof typeof permissionText] ?? p),
          },
          { name: "role_id", value: (r) => r.id },
        ],
        roles,
      ),
    ),
  });

  type Grant = Record<string, string | null>;
  const grants = await rows<Grant>(
    tx,
    sql`SELECT m.email, a.display_name AS member, r.name AS role, p.name AS project, g.created_at::text AS granted_at,
               g.revoked_at::text AS revoked_at, g.id
          FROM role_grants g JOIN members m ON m.id = g.member_id JOIN actors a ON a.id = m.actor_id
          JOIN roles r ON r.id = g.role_id LEFT JOIN projects p ON p.id = g.project_id
         ORDER BY g.id`,
  );
  counts.role_grants = grants.length;
  entries.push({
    path: "role-grants.csv",
    data: text(
      csvFile(
        ["member", "email", "role", "project", "granted_at", "revoked_at", "id"].map((name) => ({
          name,
          value: (g: Grant) =>
            name === "project" ? (g.project ?? "Across the organization") : g[name],
        })),
        grants,
      ),
    ),
  });

  type Project = {
    id: string;
    name: string;
    slug: string;
    archived_at: Date | null;
    cases: number;
  };
  const projects = await rows<Project>(
    tx,
    sql`SELECT p.id, p.name, p.slug, p.archived_at, (SELECT count(*)::int FROM cases c WHERE c.project_id = p.id) AS cases
          FROM projects p ORDER BY p.slug COLLATE "C"`,
  );
  counts.projects = projects.length;
  entries.push({
    path: "projects.csv",
    data: text(
      csvFile(
        [
          { name: "name", value: (p: Project) => p.name },
          { name: "slug", value: (p) => p.slug },
          { name: "archived_at", value: (p) => day(p.archived_at) },
          { name: "cases", value: (p) => p.cases },
          { name: "project_id", value: (p) => p.id },
        ],
        projects,
      ),
    ),
  });

  // Definitions: every version of each, as JSON, in id order.
  const definitions = {
    processes: sql`SELECT p.slug, p.name, p.project_id, p.archived_at, v.version_number, v.definition, v.created_at
                     FROM process_versions v JOIN processes p ON p.id = v.process_id ORDER BY v.id`,
    forms: sql`SELECT f.slug, f.name, f.project_id, f.archived_at, v.version_number, v.schema, v.created_at
                 FROM form_versions v JOIN forms f ON f.id = v.form_id ORDER BY v.id`,
    policies: sql`SELECT p.slug, p.name, p.citation, p.project_id, p.archived_at, v.version_number, v.text,
                         v.effective_from, v.effective_until, v.source_url, v.created_at
                    FROM policy_versions v JOIN policies p ON p.id = v.policy_id ORDER BY v.id`,
    objects: sql`SELECT o.slug, o.name, o.plural_name, o.project_id, o.archived_at,
                        (SELECT coalesce(json_agg(json_build_object('slug', a.slug, 'name', a.name, 'type', a.type, 'required', a.is_required,
                                 'unique', a.is_unique, 'multi_value', a.is_multi_value, 'config', a.config, 'archived_at', a.archived_at) ORDER BY a.id), '[]')
                           FROM attributes a WHERE a.object_id = o.id AND a.process_id IS NULL) AS attributes
                   FROM objects o ORDER BY o.id`,
  };
  for (const [name, query] of Object.entries(definitions)) {
    const found = await rows(tx, query);
    counts[name] = found.length;
    entries.push({ path: `definitions/${name}.json`, data: json(found) });
  }

  // Records are read with the cases that name them; whoever reads every project reads them all.
  if (input.everyProject) {
    const records = await rows(
      tx,
      sql`SELECT r.id, o.slug AS object, r.project_id, r.archived_at, r.created_at,
                 (SELECT coalesce(json_object_agg(a.slug, v.values), '{}') FROM (
                    SELECT av.attribute_id, json_agg(av.value ORDER BY av.ordinal) AS values
                      FROM attribute_values av WHERE av.record_id = r.id AND av.case_id IS NULL AND av.active_until IS NULL
                     GROUP BY av.attribute_id) v JOIN attributes a ON a.id = v.attribute_id) AS values
            FROM records r JOIN objects o ON o.id = r.object_id ORDER BY r.id`,
    );
    counts.records = records.length;
    entries.push({ path: "records.json", data: json(records) });
  } else {
    leftOut.push({
      what: "Records",
      why: "A record is read with the cases that name it, and you may not read every project.",
    });
  }

  const log = await auditLogCsv(tx, { until: input.asOf });
  counts.audit_events = log.count;
  entries.push({ path: "audit-log.csv", data: text(log.csv) });

  if (input.permissions.organization.has("org.records.manage")) {
    type Hold = Record<string, unknown>;
    const holds = await rows<Hold>(
      tx,
      sql`SELECT id, name, kind, reason, whole_organization, case_ids, meeting_ids, custodian_actor_ids, starts_on, ends_on,
                 created_at, released_at, protection_ended_at FROM legal_holds ORDER BY id`,
    );
    counts.legal_holds = holds.length;
    entries.push({ path: "legal-holds.json", data: json(holds) });
  } else {
    leftOut.push({ what: "Legal holds", why: "Only a records officer reads them." });
  }
  return { entries, counts, leftOut };
}
