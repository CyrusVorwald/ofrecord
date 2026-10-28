import { commentPlainText } from "@ofrecord/schemas/comment-markdown";
import { type SQL, sql } from "drizzle-orm";
import { caseReaders } from "../cases/eligibility.ts";
import { asSystem } from "../permissions.ts";
import type { Scope } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { createNotices, type NoticeInput, noticeKey } from "./index.ts";

/**
 * Following (ADR 0012; docs/api-surface.md, Inbox): a person follows a Case they take part in,
 * as Linear subscribes the people on an issue, and an explicit Follow or Unfollow overrides that.
 * Taking part is starting it, being asked on it, deciding on it, commenting on it, or being
 * mentioned or replied to in it. A followed Case's decisions and comments reach the inbox.
 */

/** The notice kinds whose recipient takes part in the Case: they were asked, mentioned, or replied to. */
const takingPart = ["assigned", "reassigned", "returned", "overdue", "mentioned", "replied"];

/**
 * Who follows which Case, the one rule both ends read, as a table of `(case_id, actor_id)` for one
 * Case or one Actor: those taking part, less an Unfollow, and every explicit Follow. The filter is
 * written into each arm, so neither end leans on the planner to push it through the union. Read as
 * the System Actor it is everyone; read as an Actor, their own rows as row-level security shows.
 */
function caseFollowing(by: { caseId: SQL } | { actorId: string }): SQL {
  const of = (caseColumn: SQL, actorColumn: SQL) =>
    "caseId" in by ? sql`${caseColumn} = ${by.caseId}` : sql`${actorColumn} = ${by.actorId}`;
  return sql`(SELECT p.case_id, p.actor_id FROM (
         SELECT x.case_id, x.actor_id FROM case_participants x WHERE ${of(sql`x.case_id`, sql`x.actor_id`)}
         UNION SELECT f.case_id, f.author_actor_id FROM comments f
                WHERE f.case_id IS NOT NULL AND ${of(sql`f.case_id`, sql`f.author_actor_id`)}
         UNION SELECT n.case_id, n.actor_id FROM notifications n
                WHERE n.kind = ANY(${textArray(takingPart)}) AND ${of(sql`n.case_id`, sql`n.actor_id`)}) p
        WHERE NOT EXISTS (SELECT 1 FROM case_follows u WHERE u.case_id = p.case_id AND u.actor_id = p.actor_id AND NOT u.following)
       UNION SELECT f.case_id, f.actor_id FROM case_follows f WHERE f.following AND ${of(sql`f.case_id`, sql`f.actor_id`)})`;
}

/**
 * The Cases the Actor follows, as a subquery of `case_id`. Read as the session's Actor, whose own
 * participant rows, notices, and Follows row-level security shows.
 */
export const followedCases = (actorId: string): SQL =>
  sql`(SELECT c.case_id FROM ${caseFollowing({ actorId })} c)`;

/** Whether the Actor follows the Case, by the same rule. */
const follows = (actorId: string, caseId: SQL): SQL =>
  sql`(${caseId} IN ${followedCases(actorId)})`;

/** Whether the Actor follows the Case now, read as the session's Actor. */
export async function following(tx: Tx, actorId: string, caseId: string): Promise<boolean> {
  const found = await rows<{ following: boolean }>(
    tx,
    sql`SELECT ${follows(actorId, sql`${caseId}::uuid`)} AS following`,
  );
  return found[0]?.following === true;
}

/**
 * Who follows a Case and may still read it, but `except`, read as the System Actor, who reads every
 * participant, notice, and Follow.
 */
async function followersOf(
  tx: Tx,
  scope: Scope,
  caseId: string,
  except: readonly string[],
): Promise<string[]> {
  const found = await asSystem(tx, scope, (inner) =>
    rows<{ actor_id: string }>(
      inner,
      sql`SELECT r.actor_id FROM ${caseReaders(caseId)}
           WHERE r.actor_id IN (SELECT c.actor_id FROM ${caseFollowing({ caseId: sql`${caseId}::uuid` })} c)
           ORDER BY r.actor_id`,
    ),
  );
  return found.map((r) => r.actor_id).filter((id) => !except.includes(id));
}

/**
 * A decision on a followed Case reaches each follower's inbox, but the person who made it (ADR
 * 0012): one `decided` notice per follower per Decision, emailed only to those who chose it.
 */
export async function noticeDecided(
  tx: Tx,
  scope: Scope,
  input: {
    projectId: string;
    caseId: string;
    decisionId: string;
    byActorId: string;
    requirementId: string;
    requirementName: string;
    outcome: string;
  },
): Promise<void> {
  await tellFollowers(tx, scope, input, "decided", input.decisionId, [scope.actorId], {
    detail: {
      decision_id: input.decisionId,
      by_actor_id: input.byActorId,
      requirement_id: input.requirementId,
      requirement_name: input.requirementName,
      outcome: input.outcome,
    },
  });
}

/** One notice of `kind` about `subjectId` to each follower of the Case but those `except` names. */
async function tellFollowers(
  tx: Tx,
  scope: Scope,
  c: { projectId: string; caseId: string },
  kind: "decided" | "commented",
  subjectId: string,
  except: string[],
  notice: Pick<NoticeInput, "detail" | "sendAfter">,
): Promise<void> {
  const followers = await followersOf(tx, scope, c.caseId, except);
  const of = { projectId: c.projectId, caseId: c.caseId, assignmentId: null, ...notice };
  await createNotices(
    tx,
    scope,
    followers.map((actorId) => ({
      kind,
      key: noticeKey.of(kind, subjectId, actorId),
      actorId,
      ...of,
    })),
  );
}

/**
 * A comment on a followed Case reaches each follower's inbox, but its author and those its own
 * mention or reply notice already told: one `commented` notice per follower per Comment, emailed
 * only to those who chose it, after the wait a mention's has, so an edit or a read settles first.
 */
export async function noticeCommented(
  tx: Tx,
  scope: Scope,
  input: {
    projectId: string;
    caseId: string;
    commentId: string;
    told: readonly string[];
    sendAfter: Date;
  },
): Promise<void> {
  await tellFollowers(
    tx,
    scope,
    input,
    "commented",
    input.commentId,
    [scope.actorId, ...input.told],
    {
      sendAfter: input.sendAfter,
      detail: { comment_id: input.commentId, by_actor_id: scope.actorId },
    },
  );
}

/** A comment's first words as one line, for a reason line or a summary. */
export const firstWords = (body: string, names: (id: string) => string, max = 140): string => {
  const said = commentPlainText(body, names).join(" ").replace(/\s+/g, " ").trim();
  return said.length > max ? `${said.slice(0, max).replace(/\s+\S*$/, "")}…` : said;
};
