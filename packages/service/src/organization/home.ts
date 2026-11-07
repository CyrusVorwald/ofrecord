import { count } from "@ofrecord/engine";
import type { HomeView, HomeViewKind } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { type SQL, sql } from "drizzle-orm";
import { refused } from "../errors.ts";
import { preferencesChanged } from "../events.ts";
import { asSystem } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";

/**
 * The home view (wave 7, OWN-1; DECISIONS.md, Inbox and My work stay separate places): where a
 * person lands on opening OfRecord, their own choice, then the Organization's default an
 * administrator sets, then the Inbox, as Linear resolves its default home view. My work's "last
 * looked" instant is the person's own too.
 */

type Stored = { kind: HomeViewKind | null; id: string | null };
type Resolved = {
  kind: HomeViewKind;
  project_slug: string | null;
  view_id: string | null;
  from: "member" | "organization" | "default";
};

const INBOX: Resolved = { kind: "inbox", project_slug: null, view_id: null, from: "default" };

/** A choice as stored, or null for none. */
const asView = (s: Stored | undefined): HomeView | null =>
  s?.kind ? { kind: s.kind, id: s.id } : null;

/**
 * Where a choice leads the caller, or undefined when it cannot: a Project's cases while it is open
 * and theirs to read, a View while it exists, lists cases, is theirs or shared, in such a Project.
 */
async function target(
  ctx: OperationContext,
  view: HomeView,
): Promise<Omit<Resolved, "from"> | undefined> {
  if (view.kind === "inbox" || view.kind === "work")
    return { kind: view.kind, project_slug: null, view_id: null };
  const readable = ctx.permissions.projectFilter("project.read", sql`p.id`);
  if (view.kind === "project") {
    const p = await one<{ slug: string }>(
      ctx.tx,
      sql`SELECT p.slug FROM projects p WHERE p.id = ${view.id}::uuid AND p.archived_at IS NULL AND ${readable}`,
    );
    return p ? { kind: "project", project_slug: p.slug, view_id: null } : undefined;
  }
  const v = await one<{ slug: string }>(
    ctx.tx,
    sql`SELECT p.slug FROM views v JOIN projects p ON p.id = v.project_id
         WHERE v.id = ${view.id}::uuid AND v.target = 'cases' AND p.archived_at IS NULL AND ${readable}
           AND (v.is_shared OR v.owner_actor_id = ${ctx.actor.id})`,
  );
  return v ? { kind: "view", project_slug: v.slug, view_id: view.id } : undefined;
}

/** The caller's own choice and the Organization's default, as stored. */
async function stored(ctx: OperationContext) {
  const mine = await one<Stored>(
    ctx.tx,
    sql`SELECT home_view AS kind, home_view_target_id AS id FROM members WHERE actor_id = ${ctx.actor.id}`,
  );
  const organization = await one<Stored>(
    ctx.tx,
    sql`SELECT default_home_view AS kind, default_home_view_target_id AS id FROM organization_settings
         WHERE organization_id = ${ctx.session.organizationId}`,
  );
  return { mine: asView(mine), organization: asView(organization) };
}

/** Where the caller lands: their choice, else the Organization's, else the Inbox; one that leads nowhere gives way quietly. */
export async function homeOf(ctx: OperationContext): Promise<Resolved> {
  const { mine, organization } = await stored(ctx);
  for (const [choice, from] of [
    [mine, "member"],
    [organization, "organization"],
  ] as const) {
    const found = choice && (await target(ctx, choice));
    if (found) return { ...found, from };
  }
  return INBOX;
}

/** The caller's own choice, as `whoami` names it beside where they land. */
export const ownHomeView = async (ctx: OperationContext) => (await stored(ctx)).mine;

/** The Organization's default, as its settings show it. */
export const defaultHomeView = async (ctx: OperationContext) => (await stored(ctx)).organization;

/** Refuses a choice that leads nowhere the caller may go, said at the field. */
async function ensureReachable(ctx: OperationContext, view: HomeView): Promise<void> {
  if (await target(ctx, view)) return;
  const message =
    view.kind === "project"
      ? "That project is archived or not one you can open."
      : "That view is gone or not one you can open.";
  throw refused(
    { code: "home-view-unavailable", message },
    { issues: [{ path: ["home_view"], message }] },
  );
}

/**
 * Refuses an Organization default that some member could not open (wave 7 review): a View must be
 * shared, and its Project, or the Project named, readable by every member who is not removed, by a
 * grant in it or across the Organization, so no one lands on the Inbox in silence.
 */
async function ensureEveryoneReaches(ctx: OperationContext, view: HomeView): Promise<void> {
  if (view.kind !== "project" && view.kind !== "view") return;
  const found = await one<{ shared: boolean; left_out: number }>(
    ctx.tx,
    sql`WITH target AS (
          SELECT ${view.kind === "view" ? sql`v.project_id, v.is_shared` : sql`${view.id}::uuid AS project_id, true AS is_shared`}
            ${view.kind === "view" ? sql`FROM views v WHERE v.id = ${view.id}::uuid` : sql``})
        SELECT t.is_shared AS shared,
               (SELECT count(*)::int FROM members m WHERE m.status <> 'removed' AND NOT EXISTS (
                  SELECT 1 FROM role_grants g JOIN roles r ON r.id = g.role_id
                   WHERE g.member_id = m.id AND g.revoked_at IS NULL
                     AND (g.project_id IS NULL OR g.project_id = t.project_id)
                     AND 'project.read' = ANY(r.permissions))) AS left_out
          FROM target t`,
  );
  const message = !found?.shared
    ? "Choose a shared view: a private one is yours alone, so everyone else would land on the Inbox."
    : found.left_out > 0
      ? `${count(found.left_out, "member")} cannot open that project, so they would land on the Inbox. Choose one everyone can open.`
      : undefined;
  if (message)
    throw refused(
      { code: "home-view-unavailable", message },
      { issues: [{ path: ["default_home_view"], message }] },
    );
}

/** Sets the Organization's default home view, null unsetting it; the caller's reach is checked as an administrator's. */
export async function setDefaultHomeView(
  ctx: OperationContext,
  view: HomeView | null,
): Promise<void> {
  if (view) {
    await ensureReachable(ctx, view);
    await ensureEveryoneReaches(ctx, view);
  }
  await ctx.tx.execute(
    sql`UPDATE organization_settings SET default_home_view = ${view?.kind ?? null}, default_home_view_target_id = ${view?.id ?? null}
         WHERE organization_id = ${ctx.session.organizationId}`,
  );
}

/** The id a write answers with `RETURNING id`, or undefined when it changed no row. */
const idOf = async (ctx: OperationContext, query: SQL) =>
  (await one<{ id: string }>(ctx.tx, query))?.id;

const updateMyPreferences = implement(contracts.updateMyPreferences, {
  scope: "own",
  async handler(ctx, input) {
    // Each write changes the row only where the value differs, so a repeated value tells no one;
    // the member id it answers is the one `preferences.changed` names.
    const changed: (string | undefined)[] = [];
    const me = ctx.actor.id;
    if (input.home_view !== undefined) {
      const view = input.home_view;
      if (view) await ensureReachable(ctx, view);
      const [kind, target] = [view?.kind ?? null, view?.id ?? null];
      // A home view is its kind and its target: one View for another is a change.
      changed.push(
        await idOf(
          ctx,
          sql`UPDATE members SET home_view = ${kind}, home_view_target_id = ${target}
               WHERE actor_id = ${me}
                 AND (home_view IS DISTINCT FROM ${kind} OR home_view_target_id IS DISTINCT FROM ${target})
               RETURNING id`,
        ),
      );
    }
    // The caller's own keys: on or off, a person's choice that changes no record (KB-7).
    if (input.single_key_shortcuts !== undefined)
      changed.push(
        await idOf(
          ctx,
          sql`UPDATE members SET single_key_shortcuts = ${input.single_key_shortcuts}
               WHERE actor_id = ${me} AND single_key_shortcuts IS DISTINCT FROM ${input.single_key_shortcuts}
               RETURNING id`,
        ),
      );
    // How they read times and their theme (wave 7, D-14; owner, 24 October).
    if (input.time_format !== undefined)
      changed.push(
        await idOf(
          ctx,
          sql`UPDATE members SET time_format = ${input.time_format}
               WHERE actor_id = ${me} AND time_format IS DISTINCT FROM ${input.time_format} RETURNING id`,
        ),
      );
    if (input.theme !== undefined)
      changed.push(
        await idOf(
          ctx,
          sql`UPDATE members SET theme = ${input.theme}
               WHERE actor_id = ${me} AND theme IS DISTINCT FROM ${input.theme} RETURNING id`,
        ),
      );
    // The person's other tabs and devices read their session again.
    const memberId = changed.find((id) => id !== undefined);
    if (memberId) ctx.emit([preferencesChanged(memberId, me)]);
    const own = await one<{
      single_key_shortcuts: boolean;
      time_format: "24h" | "12h";
      theme: "system" | "light" | "dark";
    }>(
      ctx.tx,
      sql`SELECT single_key_shortcuts, time_format, theme FROM members WHERE actor_id = ${ctx.actor.id}`,
    );
    return {
      home_view: await ownHomeView(ctx),
      home: await homeOf(ctx),
      single_key_shortcuts: own?.single_key_shortcuts ?? true,
      time_format: own?.time_format ?? "24h",
      theme: own?.theme ?? "system",
    };
  },
});

/** A soft write of the caller's own: when they last looked at My work. */
const markWorkSeen = implement(contracts.markWorkSeen, {
  scope: "own",
  async handler(ctx) {
    const before = await workSeenAt(ctx);
    await ctx.tx.execute(
      sql`UPDATE members SET work_seen_at = ${ctx.now} WHERE actor_id = ${ctx.actor.id}`,
    );
    return { seen_at: ctx.now.toISOString(), previous: before ? before.toISOString() : null };
  },
});

/** When the caller last looked at My work; null when never. */
async function workSeenAt(ctx: OperationContext): Promise<Date | null> {
  const found = await one<{ at: Date | null }>(
    ctx.tx,
    sql`SELECT work_seen_at AS at FROM members WHERE actor_id = ${ctx.actor.id}`,
  );
  return found?.at ?? null;
}

/** Getting started (wave 7, CMP-5), read from the Organization's own rows each time. */
const getStartChecklist = implement(contracts.getStartChecklist, {
  scope: "organization",
  async handler(ctx) {
    // Read with the System's reach, so an administrator who reads only some projects still sees
    // that the organization has a case.
    const found = await asSystem(ctx.tx, scopeOf(ctx), (tx) =>
      one<{
        project_slug: string | null;
        process: boolean;
        invited: boolean;
        case_started: boolean;
      }>(
        tx,
        sql`SELECT (SELECT p.slug FROM projects p WHERE p.archived_at IS NULL ORDER BY p.created_at, p.id LIMIT 1) AS project_slug,
                 EXISTS (SELECT 1 FROM processes pr JOIN projects p ON p.id = pr.project_id
                          WHERE p.archived_at IS NULL AND pr.current_version_id IS NOT NULL) AS process,
                 (SELECT count(*) FROM members m WHERE m.status <> 'removed') > 1 AS invited,
                 EXISTS (SELECT 1 FROM cases) AS case_started`,
      ),
    );
    return found ?? { project_slug: null, process: false, invited: false, case_started: false };
  },
});

export const homeOperations = [updateMyPreferences, markWorkSeen, getStartChecklist];
