import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/inbox";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { invalidFields } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { following } from "../notifications/follow.ts";
import { instantKey, type KeysetSort, pagedRowsBy, textKey } from "../pagination.ts";
import { caseIn } from "../projects.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, rows } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { type GroupRow, inboxGroups, mine } from "./groups.ts";
import { inboxReminders, inboxRows, noticeStandings } from "./read.ts";
import { cancelReminder, listMyReminders, remindMe } from "./remind-me.ts";
import { type Group, inboxChanged, later, type Marks, writeStates } from "./state.ts";

/**
 * The inbox's operations (ADR 0012; docs/api-surface.md, Inbox). Reads list the caller's groups;
 * every write is a soft write of the caller's own state, tier 1, which an Undo reverses and which
 * changes no case.
 */

type ListInput = z.output<(typeof contracts.listInbox)["input"]>;

/**
 * The filters `list-inbox` takes, over table `g` and the case `c` of a group; the reminders' group,
 * of no case, is about a process when a notice in it is about one of its cases (review S2).
 */
function listWhere(me: string, now: Date, input: ListInput): SQL {
  const snoozed = { exclude: sql`NOT g.snoozed`, only: sql`g.snoozed`, include: sql`true` }[
    input.snoozed
  ];
  return sql.join(
    [
      sql`NOT g.done`,
      snoozed,
      input.unread_only ? sql`g.unread` : sql`true`,
      input.kinds?.length ? sql`g.kinds && ${textArray(input.kinds)}` : sql`true`,
      input.from_actor_id ? sql`${input.from_actor_id}::uuid = ANY(g.bys)` : sql`true`,
      input.process_id
        ? sql`(c.process_id = ${input.process_id} OR (g.group_key LIKE 'reminders:%' AND EXISTS (
            SELECT 1 FROM ${mine(me, now)} m JOIN cases rc ON rc.id = m.case_id
             WHERE m.group_key = g.group_key AND rc.process_id = ${input.process_id}
               AND m.created_at > COALESCE(g.done_through, '-infinity'))))`
        : sql`true`,
    ],
    sql` AND `,
  );
}

/** Newest or oldest by when each came into the inbox, unread first when asked. */
function listSort(input: ListInput): KeysetSort {
  const direction = input.order === "newest" ? "desc" : "asc";
  const unreadFirst = input.unread_first === true;
  return {
    name: `${contracts.listInbox.name}:${input.order}:${unreadFirst ? "unread" : "all"}`,
    direction,
    keys: [
      ...(unreadFirst ? [textKey(sql`(CASE WHEN g.unread THEN '0' ELSE '1' END)`, "asc")] : []),
      instantKey(sql`g.moved`),
      { ...textKey(sql`g.group_key`), cursor: { field: "group_key" } },
    ],
  };
}

const listInbox = implement(contracts.listInbox, {
  scope: "handler",
  async handler(ctx, input) {
    const found = await pagedRowsBy<GroupRow>(
      ctx.tx,
      input,
      listSort(input),
      (p) =>
        sql`SELECT g.*${p.keys} FROM ${inboxGroups(ctx.actor.id, ctx.now)} g LEFT JOIN cases c ON c.id = g.case_id
             WHERE ${listWhere(ctx.actor.id, ctx.now, input)} AND ${p.after} ${p.tail}`,
    );
    const total =
      input.cursor === undefined
        ? (
            await exactlyOne<{ total: number }>(
              ctx.tx,
              sql`SELECT count(*)::int AS total FROM ${inboxGroups(ctx.actor.id, ctx.now)} g LEFT JOIN cases c ON c.id = g.case_id
                   WHERE ${listWhere(ctx.actor.id, ctx.now, input)}`,
              "inbox total",
            )
          ).total
        : null;
    return { items: await inboxRows(ctx, found.items), next_cursor: found.next_cursor, total };
  },
});

const listInboxStandings = implement(contracts.listInboxStandings, {
  scope: "handler",
  handler: async (ctx, input) => ({ standings: await noticeStandings(ctx, input.notice_ids) }),
});

const listInboxReminders = implement(contracts.listInboxReminders, {
  scope: "handler",
  handler: async (ctx) => ({ items: await inboxReminders(ctx) }),
});

const getInboxCount = implement(contracts.getInboxCount, {
  scope: "handler",
  async handler(ctx) {
    const { unread } = await exactlyOne<{ unread: number }>(
      ctx.tx,
      sql`SELECT count(*)::int AS unread FROM ${inboxGroups(ctx.actor.id, ctx.now)} g
           WHERE NOT g.done AND g.unread AND NOT g.snoozed AND g.group_key NOT LIKE 'reminders:%'`,
      "inbox count",
    );
    return { unread };
  },
});

/**
 * Up to when a mark on `g` reaches: the instant named, else and at most the later of now and the
 * group's newest notice, so a notice stamped ahead of this clock can still be read and never loops.
 */
const upTo = (ctx: OperationContext, g: Group, through: string | undefined) => {
  const limit = g.newest > ctx.now ? g.newest : ctx.now;
  const asked = through ? new Date(through) : limit;
  return asked < limit ? asked : limit;
};

/** A write over the caller's groups, answered with each it changed and its marks before. */
const writing = (
  ctx: OperationContext,
  keys: readonly string[] | null,
  next: (group: Group) => Marks | undefined,
) => writeStates(ctx.tx, scopeOf(ctx), keys, next).then((groups) => ({ groups }));

const read = (ctx: OperationContext, through: string | undefined) => (g: Group) => ({
  ...g.marks,
  read_through: later(g.marks.read_through, upTo(ctx, g, through)),
  marked_unread_at: null,
});

const markInboxRead = implement(contracts.markInboxRead, {
  scope: "own",
  handler: (ctx, input) => writing(ctx, input.group_keys, read(ctx, input.through)),
});

const markAllInboxRead = implement(contracts.markAllInboxRead, {
  scope: "own",
  handler: (ctx, input) =>
    writing(ctx, null, (g) => (g.done || !g.unread ? undefined : read(ctx, input.through)(g))),
});

/** Every notice of the group reads as new again; the mark tells a client not to read it at once. */
const markInboxUnread = implement(contracts.markInboxUnread, {
  scope: "own",
  handler: (ctx, input) =>
    writing(ctx, input.group_keys, (g) => ({
      ...g.marks,
      read_through: null,
      marked_unread_at: ctx.now,
    })),
});

const markInboxDone = implement(contracts.markInboxDone, {
  scope: "own",
  handler: (ctx, input) =>
    writing(ctx, input.group_keys, (g) => ({
      ...g.marks,
      done_through: later(g.marks.done_through, upTo(ctx, g, input.through)),
    })),
});

/** Done for every read group not snoozed, up to its newest notice, which it has read. */
const markReadInboxDone = implement(contracts.markReadInboxDone, {
  scope: "own",
  handler: (ctx) =>
    writing(ctx, null, (g) =>
      g.done || g.unread || g.snoozed
        ? undefined
        : { ...g.marks, done_through: later(g.marks.done_through, g.newest) },
    ),
});

/** Puts back the Done mark each group had, only ever moving it back. */
const undoInboxDone = implement(contracts.undoInboxDone, {
  scope: "own",
  handler: (ctx, input) => {
    const back = new Map(input.groups.map((g) => [g.group_key, g.done_through]));
    return writing(ctx, [...back.keys()], (g) => {
      const to = back.get(g.group_key);
      const was = to ? new Date(to) : null;
      const current = g.marks.done_through;
      if (!current || (was && was >= current)) return undefined;
      return { ...g.marks, done_through: was };
    });
  },
});

/**
 * When a snooze ends, the group comes back to the top: the job stamps `unsnoozed_at` and announces
 * it, so the Member's open inbox shows it; one snoozed again, unsnoozed, or woken by a newer notice
 * since has nothing to do.
 * Run as the System Actor, which reads and stamps every Member's state.
 */
export const resurfaceInbox = defineJobKind({
  name: "resurface-inbox",
  failure: null,
  quiet: "A snooze is the person's own: its failure would be one more notice to them about it.",
  payload: z.object({ actor_id: z.string(), group_key: z.string(), until: z.string() }),
  key: (p) => `resurface-inbox:${p.actor_id}:${p.group_key}:${p.until}`,
  maxAttempts: 3,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const { actor_id: me, group_key: key, until } = job.payload;
    const ended = await rows<{ group_key: string }>(
      ctx.tx,
      sql`UPDATE inbox_states s SET unsnoozed_at = snoozed_until, snoozed_until = NULL, snoozed_at = NULL
           WHERE actor_id = ${me} AND group_key = ${key} AND snoozed_until = ${until}::timestamptz
             AND NOT EXISTS (SELECT 1 FROM ${mine(me, ctx.now)} m WHERE m.group_key = ${key} AND m.created_at > s.snoozed_at)
           RETURNING group_key`,
    );
    if (ended.length === 0) return;
    ctx.emit([inboxChanged(me, [key])]);
  },
});

const snoozeInbox = implement(contracts.snoozeInbox, {
  scope: "own",
  async handler(ctx, input) {
    const until = new Date(input.until);
    if (until <= ctx.now)
      throw invalidFields([{ path: ["until"], message: "Choose a time after now." }]);
    const out = await writing(ctx, input.group_keys, (g) => ({
      ...g.marks,
      snoozed_until: until,
      snoozed_at: ctx.now,
    }));
    await resurfaceInbox.enqueueAll(
      ctx.tx,
      scopeOf(ctx),
      out.groups.map((g) => ({
        actor_id: ctx.actor.id,
        group_key: g.group_key,
        until: until.toISOString(),
      })),
      { runAt: () => until },
    );
    return out;
  },
});

const unsnoozeInbox = implement(contracts.unsnoozeInbox, {
  scope: "own",
  handler: (ctx, input) =>
    writing(ctx, input.group_keys, (g) =>
      g.marks.snoozed_until && g.marks.snoozed_until > ctx.now
        ? { ...g.marks, snoozed_until: null, snoozed_at: null, unsnoozed_at: ctx.now }
        : undefined,
    ),
});

/** Follows or unfollows a case the caller reads, overriding whether they take part in it. */
const choosing =
  (follow: boolean) =>
  async (ctx: OperationContext, input: { project_id: string; case_id: string }) => {
    const found = await caseIn(ctx.tx, input);
    const me = ctx.actor.id;
    await ctx.tx.execute(
      sql`INSERT INTO case_follows (id, organization_id, project_id, case_id, actor_id, following, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${found.id}, ${me}, ${follow}, ${me})
        ON CONFLICT (case_id, actor_id) DO UPDATE SET following = EXCLUDED.following`,
    );
    return { case_id: found.id, following: await following(ctx.tx, me, found.id) };
  };

const followCase = implement(contracts.followCase, { scope: "project", handler: choosing(true) });
const unfollowCase = implement(contracts.unfollowCase, {
  scope: "project",
  handler: choosing(false),
});

export const inboxOperations = [
  listInbox,
  listInboxStandings,
  listInboxReminders,
  getInboxCount,
  markInboxRead,
  markInboxUnread,
  markAllInboxRead,
  markInboxDone,
  undoInboxDone,
  markReadInboxDone,
  snoozeInbox,
  unsnoozeInbox,
  followCase,
  unfollowCase,
  remindMe,
  cancelReminder,
  listMyReminders,
];
