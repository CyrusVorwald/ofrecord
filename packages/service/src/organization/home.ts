import type { HomeView, HomeViewKind } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import { refused } from "../errors.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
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

/** Sets the Organization's default home view, null unsetting it; the caller's reach is checked as an administrator's. */
export async function setDefaultHomeView(
  ctx: OperationContext,
  view: HomeView | null,
): Promise<void> {
  if (view) await ensureReachable(ctx, view);
  await ctx.tx.execute(
    sql`UPDATE organization_settings SET default_home_view = ${view?.kind ?? null}, default_home_view_target_id = ${view?.id ?? null}
         WHERE organization_id = ${ctx.session.organizationId}`,
  );
}

const updateMyPreferences = implement(contracts.updateMyPreferences, {
  scope: "organization",
  async handler(ctx, input) {
    if (input.home_view !== undefined) {
      const view = input.home_view;
      if (view) await ensureReachable(ctx, view);
      await ctx.tx.execute(
        sql`UPDATE members SET home_view = ${view?.kind ?? null}, home_view_target_id = ${view?.id ?? null}
             WHERE actor_id = ${ctx.actor.id}`,
      );
    }
    return { home_view: await ownHomeView(ctx), home: await homeOf(ctx) };
  },
});

/** A soft write of the caller's own: when they last looked at My work. */
const markWorkSeen = implement(contracts.markWorkSeen, {
  scope: "organization",
  async handler(ctx) {
    await ctx.tx.execute(
      sql`UPDATE members SET work_seen_at = ${ctx.now} WHERE actor_id = ${ctx.actor.id}`,
    );
    return { seen_at: ctx.now.toISOString() };
  },
});

/** When the caller last looked at My work; null when never. */
export async function workSeenAt(ctx: OperationContext): Promise<Date | null> {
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
    const found = await one<{
      project_slug: string | null;
      process: boolean;
      invited: boolean;
      case_started: boolean;
    }>(
      ctx.tx,
      sql`SELECT (SELECT p.slug FROM projects p WHERE p.archived_at IS NULL ORDER BY p.created_at, p.id LIMIT 1) AS project_slug,
                 EXISTS (SELECT 1 FROM processes pr JOIN projects p ON p.id = pr.project_id
                          WHERE p.archived_at IS NULL AND pr.current_version_id IS NOT NULL) AS process,
                 (SELECT count(*) FROM members m WHERE m.status <> 'removed') > 1 AS invited,
                 EXISTS (SELECT 1 FROM cases) AS case_started`,
    );
    return found ?? { project_slug: null, process: false, invited: false, case_started: false };
  },
});

export const homeOperations = [updateMyPreferences, markWorkSeen, getStartChecklist];
