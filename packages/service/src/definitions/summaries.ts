import { normalize } from "@ofrecord/engine";
import { type ProcessDefinition, StoredProcessDefinition } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/processes";
import { type SQL, sql } from "drizzle-orm";
import { idKey, pagedRowsBy, rankKey } from "../pagination.ts";
import { asSystem } from "../permissions.ts";
import { implement } from "../registry/definition.ts";
import { rows } from "../session/index.ts";

type Kind = "process" | "form" | "policy";

interface Header {
  kind: Kind;
  id: string;
  slug: string;
  changed_at: string | null;
  changed_by_actor_id: string | null;
  /** An Organization's form or policy whose slug the Project's own takes, which serves no process here. */
  shadowed: boolean;
}

/**
 * A kind's rows the Project lists, its own and the Organization's, with its current version's when
 * and who, ranked by `rank` so the kinds list in turn.
 */
const headers = (kind: Kind, rank: number, table: SQL, versions: SQL, projectId: string) =>
  sql`SELECT ${rank}::int AS kind_rank, ${kind}::text AS kind, d.id, d.slug, v.created_at AS changed_at,
             v.created_by_actor_id AS changed_by_actor_id,
             (d.project_id IS NULL AND EXISTS (SELECT 1 FROM ${table} o WHERE o.project_id = ${projectId} AND o.slug = d.slug)) AS shadowed
        FROM ${table} d LEFT JOIN ${versions} v ON v.id = d.current_version_id
       WHERE ${kind === "process" ? sql`d.project_id = ${projectId}` : sql`(d.project_id = ${projectId} OR d.project_id IS NULL)`}`;

/** The forms a definition names by slug: its intake, the forms it checks, and those its requirements ask for. */
const formsOf = (d: ProcessDefinition) =>
  new Set([
    d.intake,
    ...(d.forms ?? []).map((f) => f.form),
    ...d.requirements.flatMap((r) => r.requires?.forms ?? []),
  ]);

/** Each requirement's policies, itself or by a rule table it reads, as `citersOf` counts them. */
const citesOf = (d: ProcessDefinition) =>
  [...normalize(d).requirements.values()].map(
    (r) => new Set([...(r.cites ?? []), ...r.tables.flatMap((t) => t.cites ?? [])]),
  );

/**
 * The authoring index's summaries (wave 7, AU-5), in one read so the Project's settings page asks
 * once: each process, form, and policy it lists with when its current version was published and
 * by whom, the open processes of the Project whose current version uses it (the Project's own by a
 * slug before the Organization's), and for a policy the requirements citing it and the decisions
 * of the Project made under any of its versions, which the challenger asked be counted beside the
 * citing requirements. Counted as the System, as the definer counts open cases.
 */
const listDefinitionSummaries = implement(contracts.listDefinitionSummaries, {
  scope: "project",
  handler: async (ctx, input) => {
    // The caller's own drafts, read as the caller: row security keeps every other person's out.
    const drafted = new Set(
      (
        await rows<{ id: string }>(
          ctx.tx,
          sql`SELECT coalesce(process_id, form_id, policy_id) AS id FROM unsent_texts
               WHERE place = 'version' AND body <> '' AND actor_id = ${ctx.actor.id}`,
        )
      ).map((r) => r.id),
    );
    return asSystem(ctx.tx, ctx.session, async (tx) => {
      const projectId = input.project_id;
      // A page of the processes, then the forms, then the policies, each kind by id.
      const found = await pagedRowsBy<Header>(
        tx,
        input,
        {
          name: contracts.listDefinitionSummaries.name,
          direction: "asc",
          keys: [rankKey(sql`h.kind_rank`), idKey(sql`h.id`)],
        },
        (p) =>
          sql`SELECT h.kind, h.id, h.slug, h.changed_at, h.changed_by_actor_id, h.shadowed${p.keys} FROM (
                ${headers("process", 0, sql`processes`, sql`process_versions`, projectId)}
                UNION ALL ${headers("form", 1, sql`forms`, sql`form_versions`, projectId)}
                UNION ALL ${headers("policy", 2, sql`policies`, sql`policy_versions`, projectId)}) h
               WHERE ${p.after} ${p.tail}`,
      );
      const open = (
        await rows<{ id: string; name: string; definition: unknown }>(
          tx,
          sql`SELECT p.id, p.name, v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id
               WHERE p.project_id = ${projectId} AND p.archived_at IS NULL ORDER BY p.name, p.id`,
        )
      ).map((p) => {
        // Each process's forms and citations read once, not per definition it is matched against (review N7).
        const definition = StoredProcessDefinition.parse(p.definition);
        return { ...p, forms: formsOf(definition), cites: citesOf(definition) };
      });
      const decisions = new Map(
        (
          await rows<{ policy_id: string; n: number }>(
            tx,
            sql`SELECT pv.policy_id, count(DISTINCT d.id)::int AS n
                  FROM decisions d JOIN policy_versions pv ON pv.id = ANY(d.policy_version_ids)
                 WHERE d.project_id = ${projectId} GROUP BY pv.policy_id`,
          )
        ).map((r) => [r.policy_id, r.n]),
      );
      const summary = (h: Header) => {
        const live = !h.shadowed;
        const users =
          !live || h.kind === "process"
            ? []
            : open.filter((p) =>
                h.kind === "form" ? p.forms.has(h.slug) : p.cites.some((c) => c.has(h.slug)),
              );
        return {
          kind: h.kind,
          id: h.id,
          changed_at: h.changed_at,
          changed_by_actor_id: h.changed_by_actor_id,
          used_by: users.map((p) => ({ process_id: p.id, name: p.name })),
          citing_requirements:
            h.kind === "policy" && live
              ? open.reduce((n, p) => n + p.cites.filter((c) => c.has(h.slug)).length, 0)
              : 0,
          decisions: h.kind === "policy" ? (decisions.get(h.id) ?? 0) : 0,
          your_draft: drafted.has(h.id),
        };
      };
      return { items: found.items.map(summary), next_cursor: found.next_cursor };
    });
  },
});

export const summaryOperations = [listDefinitionSummaries];
