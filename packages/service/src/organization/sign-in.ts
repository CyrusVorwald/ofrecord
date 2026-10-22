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
 * organization. The last 30 days' sign-ins are counted as the System, which reads every session,
 * and only counted: no one's session is named.
 */
const getSignInSettings = implement(contracts.getSignInSettings, {
  scope: "organization",
  async handler(ctx) {
    const since = new Date(ctx.now.getTime() - 30 * DAY_MS);
    const sessions = await asSystem(ctx.tx, ctx.session, (tx) =>
      rows<{ sign_in_methods: string[] | null; sign_in_context_class: string | null }>(
        tx,
        sql`SELECT sign_in_methods, sign_in_context_class FROM sessions
             WHERE organization_id = ${ctx.session.organizationId} AND created_at >= ${since}`,
      ),
    );
    const multi = sessions.filter(
      (s) =>
        signInFactorsOf({ methods: s.sign_in_methods, contextClass: s.sign_in_context_class }) ===
        "multi",
    ).length;
    return {
      provider: ctx.defaults.sign_in.provider,
      issuer_host: ctx.defaults.sign_in.issuer_host,
      invitation_only: true,
      session_hours: SESSION_TTL_SECONDS / 3600,
      recent_sign_ins: { total: sessions.length, multi_factor: multi },
      decisions_need_sign_in: ctx.defaults.require_sign_in_for_decisions,
      outside_participant_links: ctx.defaults.external_participant_links,
    };
  },
});

export const signInOperations = [getSignInSettings];
