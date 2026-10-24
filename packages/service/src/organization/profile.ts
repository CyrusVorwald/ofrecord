import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { implement } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { record } from "./admin.ts";

/**
 * A person's own profile (wave 7, SA-13), as Linear's Profile and Slack's Account pages hold them:
 * their name, and their sessions elsewhere. Each change is the person's own, recorded in the audit
 * log with the name before and after or how many sessions it ended.
 */

const updateMyProfile = implement(contracts.updateMyProfile, {
  scope: "organization",
  async handler(ctx, input) {
    const name = input.display_name.trim();
    if (name !== ctx.actor.displayName) {
      await ctx.tx.execute(
        sql`UPDATE actors SET display_name = ${name} WHERE id = ${ctx.actor.id} AND kind = 'member'`,
      );
      const member = await one<{ id: string }>(
        ctx.tx,
        sql`SELECT id FROM members WHERE actor_id = ${ctx.actor.id}`,
      );
      if (member)
        await record(ctx, "profile.renamed", "member", member.id, {
          from: ctx.actor.displayName,
          to: name,
        });
    }
    return { display_name: name };
  },
});

const endOtherSessions = implement(contracts.endOtherSessions, {
  scope: "organization",
  async handler(ctx) {
    const ended = await rows<{ id: string }>(
      ctx.tx,
      sql`UPDATE sessions SET revoked_at = ${ctx.now}
           WHERE actor_id = ${ctx.actor.id} AND revoked_at IS NULL AND expires_at > ${ctx.now}
             AND id IS DISTINCT FROM ${ctx.sessionId || null}::uuid
           RETURNING id`,
    );
    if (ended.length > 0)
      await audit(ctx.tx, scopeOf(ctx), {
        kind: "sessions.ended",
        actorId: ctx.actor.id,
        channel: ctx.channel,
        subjectKind: "actor",
        subjectId: ctx.actor.id,
        detail: { ended: ended.length },
      });
    return { ended: ended.length };
  },
});

export const profileOperations = [updateMyProfile, endOtherSessions];
