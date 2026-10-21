import { inboxReason } from "@ofrecord/engine";
import type { InboxNoticeKind } from "@ofrecord/schemas";
import { mentionIds } from "@ofrecord/schemas/comment-markdown";
import type { InboxNotice, InboxRow } from "@ofrecord/schemas/contracts/inbox";
import { sql } from "drizzle-orm";
import { caseOverdue } from "../cases/case-predicates.ts";
import { starterOf } from "../cases/eligibility.ts";
import { causeSentence, type StoredCause } from "../cases/no-one.ts";
import { definitionsOf, rowCatalog } from "../cases/reads.ts";
import { commentsNow } from "../comments/reads.ts";
import { actorNames, labelled, type NamedActor } from "../members.ts";
import { firstWords } from "../notifications/follow.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";
import { type GroupRow, inboxGroups, mine } from "./groups.ts";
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

/** Everything a page of groups names, read once for the page. */
async function pageContext(ctx: OperationContext, groups: GroupRow[]) {
  const me = ctx.actor.id;
  const keys = groups.map((g) => g.group_key);
  const notices = await rows<NoticeRow>(
    ctx.tx,
    sql`SELECT * FROM ${mine(me)} m WHERE m.group_key = ANY(${textArray(keys)}) ORDER BY m.created_at DESC, m.id`,
  );
  const caseIds = [...new Set(groups.flatMap((g) => (g.case_id ? [g.case_id] : [])))];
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
    starter: string;
  }>(
    tx,
    sql`SELECT cr.case_id, cr.requirement_id, cr.spec, cr.name, cr.unattended_cause AS cause, ${starterOf(sql`c`)} AS starter
          FROM case_requirements cr JOIN cases c ON c.id = cr.case_id
         WHERE cr.case_id = ANY(${uuidArray([...cases.keys()])})`,
  );
  const starters = await actorNames(tx, [
    ...new Set(named.flatMap((r) => (r.cause ? [r.starter] : []))),
  ]);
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
        rowCatalog(definitions.get(version), r.requirement_id, r.spec).name(r.requirement_id) ??
        r.requirement_id;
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
      c.body ? [[c.id, firstWords(c.body, (id) => names[id] ?? "Someone")] as const] : [],
    ),
  );
}

type Page = Awaited<ReturnType<typeof pageContext>> & { now: Date };

/** The requirement a notice is about: its assignment's, a decision's, or a raised one's. */
function requirementOf(n: NoticeRow, page: Page): { id: string; name: string } | null {
  const id =
    (n.assignment_id ? page.requirements.ofAssignment.get(n.assignment_id) : undefined) ??
    text(n.detail.requirement_id);
  if (!id) return null;
  const name =
    page.requirements.names.get(`${n.case_id}:${id}`) ?? text(n.detail.requirement_name) ?? id;
  return { id, name };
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
      fromName: from ? (page.requirements.names.get(`${n.case_id}:${from}`) ?? from) : undefined,
      escalated: n.detail.escalated === true,
      fallback: n.detail.fallback === true,
      what:
        n.kind === "no_one_able"
          ? page.requirements.causes.get(`${n.case_id}:${requirement?.id}`)
          : text(n.detail.what),
      ceiling: text(n.detail.to),
      status: text(n.detail.status),
      manual: n.kind === "reminder" && typeof n.detail.by_actor_id === "string",
    }),
    excerpt,
    comment_id: commentId,
    requirement,
    assignment_id: n.assignment_id,
    outcome,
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
