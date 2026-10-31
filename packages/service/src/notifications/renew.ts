import { sql } from "drizzle-orm";
import { z } from "zod";
import { defineJobKind } from "../jobs/define.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import { RENEW_BEFORE_MS, RENEW_LINK_JOB, renewKey } from "./delivery-queue.ts";
import { createNotice, noticeKey } from "./index.ts";

/**
 * A new link before an emailed link stops (wave 7, ET-8; DocuSign's expiry warning): three days
 * before it expires, the `resent` notice with a fresh link goes to its person, only while its
 * Assignment is open and the link unused, no newer link went to them for it, and no notice of it
 * reached them in those three days (a reminder the Process sent already carried a fresh link). It
 * is keyed as the link's own resend, so one asked for by hand is not sent twice.
 */
export const renewExpiringLink = defineJobKind({
  name: RENEW_LINK_JOB,
  failure: null,
  quiet:
    "A renewal that fails loses nothing: the link still works until it expires, and the page it opens offers a new one.",
  payload: z.object({ magic_link_id: z.string() }),
  key: renewKey,
  maxAttempts: 3,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const since = new Date(ctx.now.getTime() - RENEW_BEFORE_MS);
    const link = await one<{
      id: string;
      actor_id: string;
      assignment_id: string;
      project_id: string;
      case_id: string;
    }>(
      ctx.tx,
      sql`SELECT l.id, l.actor_id, l.assignment_id, a.project_id, a.case_id FROM magic_links l
            JOIN assignments a ON a.id = l.assignment_id
           WHERE l.id = ${job.payload.magic_link_id} AND a.status = 'open'
             AND l.used_at IS NULL AND l.revoked_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM magic_links o WHERE o.assignment_id = l.assignment_id AND o.actor_id = l.actor_id
                               AND o.created_at > l.created_at)
             AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.assignment_id = l.assignment_id AND n.actor_id = l.actor_id
                               AND n.sent_at >= ${since})`,
    );
    if (!link) return;
    await createNotice(ctx.tx, scopeOf(ctx), {
      kind: "resent",
      key: noticeKey.resent(link.id),
      actorId: link.actor_id,
      projectId: link.project_id,
      caseId: link.case_id,
      assignmentId: link.assignment_id,
      detail: { link_id: link.id, renewed: true },
    });
  },
});
