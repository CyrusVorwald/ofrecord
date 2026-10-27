import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { notFound } from "../errors.ts";
import { implement } from "../registry/definition.ts";
import { RUN_AGAIN } from "../registry/idempotency.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { memberColumns, record } from "./admin.ts";

/** A CSV field: quoted when it holds a comma, a quote, or a line break, its quotes doubled. */
export const csvField = (value: string): string =>
  /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/** A field a spreadsheet would read as a formula starts with a quote, so it reads as text. */
const safe = (value: string) => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);

const day = (at: Date | null) => at?.toISOString().slice(0, 10) ?? "";

interface Exported {
  display_name: string;
  email: string;
  status: string;
  joined_at: Date | null;
  last_seen_at: Date | null;
  roles: string[] | null;
}

/**
 * The members as CSV, filtered as the table is, with their roles in force by name and where, and
 * when they joined and were last seen: the members export's, and the organization export's.
 */
export async function exportedMembers(
  tx: Tx,
  now: Date,
  input: { q?: string | undefined; status?: string | undefined; createdBy?: Date | undefined },
): Promise<{ csv: string; count: number }> {
  const q = input.q ? `%${input.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const found = await rows<Exported>(
    tx,
    sql`SELECT x.display_name, x.email, x.status, x.joined_at, x.last_seen_at,
               (SELECT array_agg(r.name || COALESCE(' in ' || p.name, ' across the organization') ORDER BY r.name, p.name)
                  FROM role_grants g JOIN roles r ON r.id = g.role_id LEFT JOIN projects p ON p.id = g.project_id
                 WHERE g.member_id = x.id AND g.revoked_at IS NULL) AS roles
          FROM (SELECT ${memberColumns(now)} FROM members m JOIN actors a ON a.id = m.actor_id) x
         WHERE (${input.status ?? null}::text IS NULL OR x.status = ${input.status ?? null})
           AND (${q}::text IS NULL OR x.display_name ILIKE ${q} OR x.email ILIKE ${q})
           AND (${input.createdBy ?? null}::timestamptz IS NULL OR x.created_at <= ${input.createdBy ?? null}::timestamptz)
         ORDER BY lower(x.display_name), x.id`,
  );
  const header = ["Name", "Email", "Status", "Roles", "Joined", "Last seen"];
  const lines = found.map((m) =>
    [
      m.display_name,
      m.email,
      m.status,
      (m.roles ?? []).join("; "),
      day(m.joined_at),
      day(m.last_seen_at),
    ]
      .map((v) => csvField(safe(v)))
      .join(","),
  );
  return { csv: `${[header.join(","), ...lines].join("\r\n")}\r\n`, count: found.length };
}

/**
 * The members as CSV (wave 7, SA-2), as Linear's Export CSV: those the table shows, filtered as it
 * is. The export itself is in the audit log, with who made it and what it held (FLOWS.md, Export
 * data). The file is never kept for a replay of its key, which runs it again (second review S5),
 * so no member's name or email waits in the idempotency store.
 */
const exportMembers = implement(contracts.exportMembers, {
  scope: "organization",
  storedAnswer: () => RUN_AGAIN,
  async handler(ctx, input) {
    const { csv, count } = await exportedMembers(ctx.tx, ctx.now, input);
    await audit(ctx.tx, scopeOf(ctx), {
      kind: "members.exported",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "organization",
      subjectId: ctx.session.organizationId,
      detail: { count, q: input.q ?? null, status: input.status ?? null },
    });
    return { filename: `members-${day(ctx.now)}.csv`, csv, count };
  },
});

/**
 * Renames the Organization (wave 7, SA-8) and sets its short name (outside O1); its slug stays, as
 * every address holds it.
 */
const updateOrganization = implement(contracts.updateOrganization, {
  scope: "organization",
  async handler(ctx, input) {
    const id = ctx.session.organizationId;
    const before = await one<{ name: string; short_name: string | null }>(
      ctx.tx,
      sql`SELECT name, short_name FROM organizations WHERE id = ${id}`,
    );
    if (!before) throw notFound("That organization was not found.");
    if (before.name !== input.name) {
      await ctx.tx.execute(sql`UPDATE organizations SET name = ${input.name} WHERE id = ${id}`);
      await record(ctx, "settings.changed", "organization", id, {
        setting: "name",
        from: before.name,
        to: input.name,
      });
    }
    // The short name outside people's emails come from (wave 7, outside O1).
    const short = input.short_name === undefined ? before.short_name : input.short_name;
    if (short !== before.short_name) {
      await ctx.tx.execute(sql`UPDATE organizations SET short_name = ${short} WHERE id = ${id}`);
      await record(ctx, "settings.changed", "organization", id, {
        setting: "short_name",
        from: before.short_name,
        to: short,
      });
    }
    const after = await one<{ id: string; name: string; short_name: string | null; slug: string }>(
      ctx.tx,
      sql`SELECT id, name, short_name, slug FROM organizations WHERE id = ${id}`,
    );
    if (!after) throw notFound("That organization was not found.");
    return after;
  },
});

export const memberExportOperations = [exportMembers, updateOrganization];
