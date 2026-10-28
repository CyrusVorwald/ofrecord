import * as contracts from "@ofrecord/schemas/contracts/organization";
import { signInFactorsOf } from "@ofrecord/schemas/identification";
import { sql } from "drizzle-orm";
import { SESSION_TTL_SECONDS } from "../auth/sessions.ts";
import { asSystem } from "../permissions.ts";
import { implement } from "../registry/definition.ts";
import { rows } from "../session/index.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How people sign in (wave 7, SA-14; DECISIONS.md, "How people sign in"), from the deployment
 * profile and the service, as Linear's Security page states its rules: nothing here is set by the
 * organization. The last 30 days' sign-ins are counted from the audit log, which keeps them, as the
 * System, which reads every one, and only counted: no one's sign-in is named. A session is deleted
 * about a day after it expires, so it cannot say (runtime R2-16).
 */
const getSignInSettings = implement(contracts.getSignInSettings, {
  scope: "organization",
  async handler(ctx) {
    const since = new Date(ctx.now.getTime() - 30 * DAY_MS);
    // Grouped by how people signed in, a few kinds, each classified by the one rule of factors.
    const kinds = await asSystem(ctx.tx, ctx.session, (tx) =>
      rows<{ methods: string[] | null; context_class: string | null; n: number }>(
        tx,
        sql`SELECT detail->'methods' AS methods, detail->>'context_class' AS context_class, count(*)::int AS n
              FROM audit_events
             WHERE organization_id = ${ctx.session.organizationId} AND kind = 'sign_in.succeeded' AND occurred_at >= ${since}
             GROUP BY 1, 2`,
      ),
    );
    const count = (multi: boolean) =>
      kinds
        .filter(
          (k) =>
            !multi ||
            signInFactorsOf({ methods: k.methods, contextClass: k.context_class }) === "multi",
        )
        .reduce((sum, k) => sum + k.n, 0);
    return {
      provider: ctx.defaults.sign_in.provider,
      issuer_host: ctx.defaults.sign_in.issuer_host,
      invitation_only: true,
      session_hours: SESSION_TTL_SECONDS / 3600,
      recent_sign_ins: { total: count(false), multi_factor: count(true) },
      decisions_need_sign_in: ctx.defaults.require_sign_in_for_decisions,
      outside_participant_links: ctx.defaults.external_participant_links,
    };
  },
});

export const signInOperations = [getSignInSettings];
