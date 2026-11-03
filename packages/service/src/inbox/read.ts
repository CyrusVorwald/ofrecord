import { asks, humanizeKey, inboxReason, SOMEONE, stepSubject } from "@ofrecord/engine";
import type { InboxNoticeKind } from "@ofrecord/schemas";
import { mentionIds } from "@ofrecord/schemas/comment-markdown";
import { exportKinds } from "@ofrecord/schemas/contracts/exports";
import type { InboxAskStanding, InboxNotice, InboxRow } from "@ofrecord/schemas/contracts/inbox";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { actorFor } from "../cases/actor.ts";
import { caseOverdue } from "../cases/case-predicates.ts";
import { inMyWork } from "../cases/eligibility.ts";
import { loadCases } from "../cases/load-state.ts";
import { causeActorIds, causeSentence, type StoredCause } from "../cases/no-one.ts";
import { assignmentsByIds, definitionsOf, rowCatalog } from "../cases/reads.ts";
import { commentsNow } from "../comments/reads.ts";
import { actorNames, labelled, type NamedActor } from "../members.ts";
import { firstWords } from "../notifications/follow.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { type GroupRow, inboxGroups, mine, remindersKey } from "./groups.ts";
import { mainFirst } from "./rank.ts";
import { iso, later } from "./state.ts";

/**
 * The inbox's rows (ADR 0012; docs/api-surface.md, Inbox): each group with its case, its notices,
 * and the engine's reason for each, everything a page names read once for the page.
 */

interface NoticeRow {
  id: string;
  kind: InboxNoticeKind;
  case_id: string | null;
  assignment_id: string | null;
  detail: Record<string, unknown>;
  created_at: Date;
  by_actor_id: string | null;
  group_key: string;
}

interface CaseRow {
  id: string;
  project_id: string;
  number: number;
  title: string;
  process_name: string;
  state: "active" | "approved" | "closed" | "rejected";
  overdue: boolean;
  process_version_id: string;
}

type ActorKind = NonNullable<InboxNotice["actor"]>["kind"];

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;

/** The most notices a reminders row reads, newest first. */
const REMINDERS_READ = 100;

/** Everything a page of groups names, read once for the page. */
async function pageContext(ctx: OperationContext, groups: GroupRow[]) {
  const me = ctx.actor.id;
  const keys = groups.map((g) => g.group_key);
  // A case's group is bounded by its case's life; the reminders' grows for the person's whole term,
  // so its row reads its newest notices alone (review S3).
  const notices = await rows<NoticeRow>(
    ctx.tx,
    sql`SELECT * FROM (SELECT m.*, row_number() OVER (PARTITION BY m.group_key ORDER BY m.created_at DESC, m.id) AS nth
                         FROM ${mine(me, ctx.now)} m WHERE m.group_key = ANY(${textArray(keys)})) m
         WHERE m.group_key NOT LIKE 'reminders:%' OR m.nth <= ${REMINDERS_READ}
         ORDER BY m.created_at DESC, m.id`,
  );
  // The reminders' group names no case of its own: its notices' cases name their requirements.
  const caseIds = [
    ...new Set([
      ...groups.flatMap((g) => (g.case_id ? [g.case_id] : [])),
      ...notices.flatMap((n) => (n.case_id ? [n.case_id] : [])),
    ]),
  ];
  const cases = await casesOf(ctx, caseIds);
  const requirements = await requirementNames(ctx.tx, cases, notices);
  const comments = await commentExcerpts(
    ctx.tx,
    notices.flatMap((n) => text(n.detail.comment_id) ?? []),
  );
  const actors = await rows<NamedActor>(
    ctx.tx,
    sql`SELECT id, display_name, kind FROM actors WHERE id = ANY(${uuidArray([...new Set(notices.flatMap((n) => n.by_actor_id ?? []))])})`,
  );
  const names = await labelled(ctx.tx, actors);
  return {
    notices,
    cases,
    requirements,
    comments,
    actors: new Map(
      actors.map((a) => [a.id, { ...a, display_name: names[a.id] ?? a.display_name }]),
    ),
  };
}

async function casesOf(ctx: OperationContext, ids: string[]): Promise<Map<string, CaseRow>> {
  if (ids.length === 0) return new Map();
  const found = await rows<CaseRow>(
    ctx.tx,
    sql`SELECT c.id, c.project_id, c.number, c.title, pr.name AS process_name, COALESCE(c.final_state, 'active') AS state,
               ${caseOverdue(ctx.now)} AS overdue, c.process_version_id
          FROM cases c JOIN processes pr ON pr.id = c.process_id
         WHERE c.id = ANY(${uuidArray(ids)})`,
  );
  return new Map(found.map((c) => [c.id, c]));
}

/**
 * The requirement each notice names, by `<case>:<requirement>`, why no one can act on each such one
 * now (CL-1), and each assignment's requirement.
 */
async function requirementNames(tx: Tx, cases: Map<string, CaseRow>, notices: NoticeRow[]) {
  const named = await rows<{
    case_id: string;
    requirement_id: string;
    spec: never;
    name: string | null;
    cause: StoredCause | null;
  }>(
    tx,
    sql`SELECT cr.case_id, cr.requirement_id, cr.spec, cr.name, cr.no_one_able_cause AS cause
          FROM case_requirements cr
         WHERE cr.case_id = ANY(${uuidArray([...cases.keys()])})`,
  );
  const starters = await actorNames(tx, [...new Set(named.flatMap((r) => causeActorIds(r.cause)))]);
  const causes = new Map(
    named.flatMap((r) =>
      r.cause
        ? [[`${r.case_id}:${r.requirement_id}`, causeSentence(r.cause, starters)] as const]
        : [],
    ),
  );
  const definitions = await definitionsOf(
    tx,
    [...cases.values()].map((c) => c.process_version_id),
  );
  const names = new Map(
    named.map((r) => {
      const version = cases.get(r.case_id)?.process_version_id ?? "";
      const name =
        r.name ??
        rowCatalog(definitions.get(version), r.requirement_id, r.spec).label(r.requirement_id);
      return [`${r.case_id}:${r.requirement_id}`, name] as const;
    }),
  );
  const assignmentIds = notices.flatMap((n) => n.assignment_id ?? []);
  const asked = await rows<{ id: string; requirement_id: string }>(
    tx,
    sql`SELECT a.id, cr.requirement_id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.id = ANY(${uuidArray(assignmentIds)})`,
  );
  return { names, causes, ofAssignment: new Map(asked.map((a) => [a.id, a.requirement_id])) };
}

/** Each comment's first words as plain text, its mentions named; none for one deleted. */
async function commentExcerpts(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const found = await commentsNow(tx, [...new Set(ids)], sql`true`);
  const names = await actorNames(
    tx,
    found.flatMap((c) => (c.body ? mentionIds(c.body) : [])),
  );
  return new Map(
    found.flatMap((c) =>
      c.body ? [[c.id, firstWords(c.body, (id) => names[id] ?? SOMEONE)] as const] : [],
    ),
  );
}

/** The kinds of notice that asked the reader to act on a requirement, whose ask a row says the state of. */
const asking = new Set<InboxNoticeKind>([
  "assigned",
  "reassigned",
  "returned",
  "reminder",
  "due_soon",
  "overdue",
]);

type Standing = z.infer<typeof InboxAskStanding>;
const DONE: Standing = { state: "done", sentence: "No longer waiting on you." };

/**
 * Where each ask the page's notices told of stands now, by `<case>:<requirement>` (wave 7, IW-1):
 * waiting on the reader while My work lists it for them (`inMyWork`); no longer, once its
 * requirement is no longer to be worked or the case ended; else, read from the case's evaluation,
 * what it waits for while something holds it, or no longer theirs once it asks someone else. Only
 * the cases of asks still open and not in the reader's work are evaluated, each once.
 */
async function standingsOf(
  ctx: OperationContext,
  notices: NoticeRow[],
  ofAssignment: Map<string, string>,
): Promise<Map<string, Standing>> {
  const asked = [
    ...new Set(
      notices.flatMap((n) => {
        if (!asking.has(n.kind) || !n.case_id) return [];
        const id =
          (n.assignment_id ? ofAssignment.get(n.assignment_id) : undefined) ??
          text(n.detail.requirement_id);
        return id ? [`${n.case_id}:${id}`] : [];
      }),
    ),
  ];
  if (asked.length === 0) return new Map();
  const caseIds = [...new Set(asked.map((k) => k.slice(0, 36)))];
  const found = await rows<{ key: string; workable: boolean; mine: boolean }>(
    ctx.tx,
    sql`SELECT cr.case_id || ':' || cr.requirement_id AS key,
               (c.final_state IS NULL AND (cr.status = 'open' OR cr.awaiting_reconfirmation)) AS workable,
               EXISTS (SELECT 1 FROM assignments a WHERE a.case_requirement_id = cr.id AND a.status = 'open'
                         AND ${inMyWork(ctx.actor.id, ctx.now)}) AS mine
          FROM case_requirements cr JOIN cases c ON c.id = cr.case_id
         WHERE cr.case_id = ANY(${uuidArray(caseIds)})`,
  );
  const byKey = new Map(found.map((r) => [r.key, r]));
  const out = new Map<string, Standing>();
  const evaluate: string[] = [];
  for (const key of asked) {
    const r = byKey.get(key);
    if (r?.mine) out.set(key, { state: "waiting_on_you", sentence: null });
    else if (!r?.workable) out.set(key, DONE);
    else evaluate.push(key);
  }
  const loaded = await loadCases(ctx, [...new Set(evaluate.map((k) => k.slice(0, 36)))]);
  for (const key of evaluate) {
    const l = loaded.get(key.slice(0, 36));
    const said = l && asks(l.state, ctx.now, actorFor(ctx, l.projectId)).get(key.slice(37));
    const waiting = said?.blocked ? (said.waiting ?? said.ask) : null;
    out.set(key, waiting ? { state: "waiting", sentence: waiting } : DONE);
  }
  return out;
}

type Page = Awaited<ReturnType<typeof pageContext>> & { now: Date };

/** The requirement a notice is about: its assignment's, a decision's, or a raised one's. */
function requirementOf(n: NoticeRow, page: Page): { id: string; name: string } | null {
  const id =
    (n.assignment_id ? page.requirements.ofAssignment.get(n.assignment_id) : undefined) ??
    text(n.detail.requirement_id);
  if (!id) return null;
  const named = (of: string) => page.requirements.names.get(`${n.case_id}:${of}`);
  const name = named(id) ?? text(n.detail.requirement_name) ?? humanizeKey(id);
  // A condition's part by the step it was set on: its words are a sentence of their own.
  return { id, name: stepSubject(id, name, named) };
}

/** What a reason line names: why no one can act, what was exported, or the notice's own `what`. */
function whatOf(n: NoticeRow, page: Page, requirement: { id: string } | null) {
  if (n.kind === "no_one_able")
    return page.requirements.causes.get(`${n.case_id}:${requirement?.id}`);
  return text(
    n.kind === "export_ready" || n.kind === "import_done" ? n.detail.said : n.detail.what,
  );
}

/** The export a ready notice is about, and its kind; null for any other notice. */
function exportOf(n: NoticeRow): InboxNotice["export"] {
  const id = text(n.detail.export_id);
  const kind = exportKinds.find((k) => k === n.detail.what);
  return n.kind === "export_ready" && id && kind ? { id, kind } : null;
}

/** The import a done notice is about, which its row opens; null for any other notice (R2-S4). */
function importOf(n: NoticeRow) {
  const id = text(n.detail.import_id);
  const fileName = text(n.detail.file_name);
  return n.kind === "import_done" && id && fileName ? { id, file_name: fileName } : null;
}

/** One notice as the inbox shows it, with the engine's reason line. */
function noticeOf(n: NoticeRow, group: GroupRow, page: Page): InboxNotice {
  const actor = n.by_actor_id ? page.actors.get(n.by_actor_id) : undefined;
  const requirement = requirementOf(n, page);
  const commentId = text(n.detail.comment_id) ?? null;
  const excerpt =
    (commentId ? page.comments.get(commentId) : undefined) ?? text(n.detail.rationale) ?? null;
  const from = text(n.detail.from_requirement_id);
  const outcome = text(n.detail.outcome) ?? null;
  return {
    id: n.id,
    kind: n.kind,
    created_at: n.created_at.toISOString(),
    unread: n.created_at > later(group.read_through, group.done_through ?? new Date(0)),
    actor: actor ? { id: actor.id, name: actor.display_name, kind: actor.kind as ActorKind } : null,
    reason: inboxReason(n.kind, {
      by: actor?.display_name,
      requirement: requirement?.name,
      excerpt: excerpt ?? undefined,
      outcome: outcome ?? undefined,
      fromName: from
        ? (page.requirements.names.get(`${n.case_id}:${from}`) ?? humanizeKey(from))
        : undefined,
      escalated: n.detail.escalated === true,
      fallback: n.detail.fallback === true,
      what: whatOf(n, page, requirement),
      ceiling: text(n.detail.to),
      status: text(n.detail.status),
      manual: n.kind === "reminder" && typeof n.detail.by_actor_id === "string",
      // A list's export says when its rows were read (re-check R3-S2).
      readAt:
        n.kind === "export_ready" && text(n.detail.read_at)
          ? new Date(String(n.detail.read_at))
          : undefined,
    }),
    excerpt,
    comment_id: commentId,
    requirement,
    assignment_id: n.assignment_id,
    outcome,
    export: exportOf(n),
    import: importOf(n),
  };
}

/** A group's row: its case, its main notice and the others, and the caller's state of it. */
function rowOf(group: GroupRow, page: Page): InboxRow | undefined {
  const shown = page.notices.filter(
    (n) =>
      n.group_key === group.group_key &&
      (group.done || n.created_at > (group.done_through ?? new Date(0))),
  );
  const ranked = shown.map((n) => {
    const notice = noticeOf(n, group, page);
    return { notice, kind: n.kind, created_at: n.created_at, unread: notice.unread };
  });
  const [main, ...others] = mainFirst(ranked, page.now).map((r) => r.notice);
  if (!main) return undefined;
  const c = group.case_id ? page.cases.get(group.case_id) : undefined;
  return {
    id: group.group_key,
    case: c ? (({ process_version_id: _version, ...shown }) => shown)(c) : null,
    main,
    others,
    unread: group.unread,
    done: group.done,
    snoozed_until: group.snoozed ? iso(group.snoozed_until) : null,
    moved_to_inbox_at: group.moved.toISOString(),
    marked_unread_at: iso(group.marked_unread_at),
  };
}

/** Groups as inbox rows, in the order given, each read once. */
export async function inboxRows(ctx: OperationContext, groups: GroupRow[]): Promise<InboxRow[]> {
  if (groups.length === 0) return [];
  const page = { ...(await pageContext(ctx, groups)), now: ctx.now };
  return groups.flatMap((g) => rowOf(g, page) ?? []);
}

/**
 * Where the asks of the caller's notices `ids` stand now, by the notice's id (`list-inbox-standings`):
 * each asking notice of theirs about a requirement, read as `standingsOf` reads it.
 */
export async function noticeStandings(
  ctx: OperationContext,
  ids: readonly string[],
): Promise<Record<string, Standing>> {
  if (ids.length === 0) return {};
  const notices = await rows<NoticeRow>(
    ctx.tx,
    sql`SELECT * FROM ${mine(ctx.actor.id, ctx.now)} m WHERE m.id = ANY(${uuidArray([...ids])})`,
  );
  const assigned = await rows<{ id: string; requirement_id: string }>(
    ctx.tx,
    sql`SELECT a.id, cr.requirement_id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
         WHERE a.id = ANY(${uuidArray(notices.flatMap((n) => n.assignment_id ?? []))})`,
  );
  const ofAssignment = new Map(assigned.map((a) => [a.id, a.requirement_id]));
  const known = await standingsOf(ctx, notices, ofAssignment);
  const out: Record<string, Standing> = {};
  for (const n of notices) {
    const id =
      (n.assignment_id ? ofAssignment.get(n.assignment_id) : undefined) ??
      text(n.detail.requirement_id);
    const standing = asking.has(n.kind) && id ? known.get(`${n.case_id}:${id}`) : undefined;
    if (standing) out[n.id] = standing;
  }
  return out;
}

/** Inbox rows by group key, Done ones too, for the change feed (ADR 0011); none for a group gone. */
export async function inboxRowsByKeys(
  ctx: OperationContext,
  keys: readonly string[],
): Promise<InboxRow[]> {
  if (keys.length === 0) return [];
  const groups = await rows<GroupRow>(
    ctx.tx,
    sql`SELECT g.* FROM ${inboxGroups(ctx.actor.id, ctx.now)} g WHERE g.group_key = ANY(${textArray([...keys])}) ORDER BY g.group_key`,
  );
  return inboxRows(ctx, groups);
}

/** The most reminders `list-inbox-reminders` answers, one per assignment. */
const REMINDERS_SHOWN = 50;

/**
 * The caller's automatic reminders the Inbox folds into one row (wave 7, IW-2), as
 * `list-inbox-reminders` answers them: those since the group's Done mark, else, once every one is
 * Done, all of them, as the row the pane keeps showing; the soonest due first, one per assignment, each with
 * its assignment as My work lists it and where its ask stands now.
 */
export async function inboxReminders(ctx: OperationContext) {
  const me = ctx.actor.id;
  const key = remindersKey(me);
  // Those after the Done mark, else, once every one is Done, the newest; one per assignment, the
  // newest 50, in the query, so a person's whole history is never read (review S3).
  const kept = await rows<NoticeRow>(
    ctx.tx,
    sql`WITH g AS (SELECT s.done_through, EXISTS (SELECT 1 FROM ${mine(me, ctx.now)} m WHERE m.group_key = ${key}
                     AND m.created_at > COALESCE(s.done_through, '-infinity')) AS open
                     FROM (SELECT (SELECT done_through FROM inbox_states WHERE actor_id = ${me} AND group_key = ${key}) AS done_through) s)
        SELECT * FROM (
          SELECT DISTINCT ON (m.assignment_id) m.* FROM ${mine(me, ctx.now)} m, g
           WHERE m.group_key = ${key} AND m.assignment_id IS NOT NULL
             AND (NOT g.open OR m.created_at > COALESCE(g.done_through, '-infinity'))
           ORDER BY m.assignment_id, m.created_at DESC, m.id) newest
        ORDER BY created_at DESC, id
        LIMIT ${REMINDERS_SHOWN}`,
  );
  const assignments = new Map(
    (
      await assignmentsByIds(
        ctx,
        kept.flatMap((n) => n.assignment_id ?? []),
      )
    ).map((a) => [a.id, a]),
  );
  const standings = await noticeStandings(
    ctx,
    kept.map((n) => n.id),
  );
  const items = kept.flatMap((n) => {
    const assignment = n.assignment_id ? assignments.get(n.assignment_id) : undefined;
    return assignment
      ? [
          {
            notice_id: n.id,
            created_at: n.created_at.toISOString(),
            assignment,
            standing: standings[n.id] ?? null,
          },
        ]
      : [];
  });
  // The soonest due first, those with no deadline last, newest first among equals (wave 7, daily
  // walkthrough D-13), as the pane is read to pick what to do next.
  const due = (i: (typeof items)[number]) =>
    i.assignment.due_at === null
      ? Number.POSITIVE_INFINITY
      : new Date(i.assignment.due_at).getTime();
  return items.sort((a, b) => due(a) - due(b));
}
