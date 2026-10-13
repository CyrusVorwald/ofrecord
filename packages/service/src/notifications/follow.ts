import { commentPlainText } from "@ofrecord/schemas/comment-markdown";
import { type SQL, sql } from "drizzle-orm";
import { caseReaders } from "../cases/eligibility.ts";
import { asSystem } from "../permissions.ts";
import type { Scope } from "../scope.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { createNotices, type NoticeInput, noticeKey } from "./index.ts";

/**
 * Following (DECISIONS.md, following is automatic; docs/api-surface.md, Inbox): a person follows a
 * Case they take part in, as Linear subscribes the people on an issue, and an explicit Follow or
 * Unfollow overrides that. Taking part is starting it, being asked on it, deciding on it,
 * commenting on it, or being mentioned or replied to in it. A followed Case's decisions and
 * comments reach the inbox.
 */

/** The notice kinds whose recipient takes part in the Case: they were asked, mentioned, or replied to. */
const takingPart = ["assigned", "reassigned", "returned", "overdue", "mentioned", "replied"];

/** Who takes part in a Case, as a table `p` of `actor_id`; read as the System Actor, it is everyone. */
const partOf = (caseId: SQL): SQL =>
  sql`(SELECT x.actor_id FROM case_participants x WHERE x.case_id = ${caseId}
       UNION SELECT f.author_actor_id FROM comments f WHERE f.case_id = ${caseId}
       UNION SELECT n.actor_id FROM notifications n WHERE n.case_id = ${caseId} AND n.kind = ANY(${textArray(takingPart)}))`;

/**
 * The Cases the Actor follows, as a subquery of `case_id`. Read as the session's Actor, whose own
 * participant rows, notices, and Follows row-level security shows.
 */
export const followedCases = (actorId: string): SQL =>
  sql`(SELECT p.case_id FROM (
         SELECT x.case_id FROM case_participants x WHERE x.actor_id = ${actorId}
         UNION SELECT f.case_id FROM comments f WHERE f.author_actor_id = ${actorId} AND f.case_id IS NOT NULL
         UNION SELECT n.case_id FROM notifications n WHERE n.actor_id = ${actorId} AND n.kind = ANY(${textArray(takingPart)})) p
        WHERE NOT EXISTS (SELECT 1 FROM case_follows u WHERE u.case_id = p.case_id AND u.actor_id = ${actorId} AND NOT u.following)
       UNION SELECT f.case_id FROM case_follows f WHERE f.actor_id = ${actorId} AND f.following)`;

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
           WHERE r.actor_id IN (
                   SELECT p.actor_id FROM ${partOf(sql`${caseId}::uuid`)} p
                    WHERE NOT EXISTS (SELECT 1 FROM case_follows u WHERE u.case_id = ${caseId} AND u.actor_id = p.actor_id AND NOT u.following)
                   UNION SELECT f.actor_id FROM case_follows f WHERE f.case_id = ${caseId} AND f.following)
           ORDER BY r.actor_id`,
    ),
  );
  return found.map((r) => r.actor_id).filter((id) => !except.includes(id));
}

/**
 * A decision on a followed Case reaches each follower's inbox, but the person who made it
 * (DECISIONS.md, following is automatic): one `decided` notice per follower per Decision, emailed
 * only to those who chose it.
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
