import {
  caseLine,
  decisionSentence,
  evaluate,
  explanationsOf,
  explanationWithDue,
  formatDate,
  isPending,
  participantPage,
} from "@ofrecord/engine";
import type { Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { linkSession, type Resolved } from "../auth/magic-links.ts";
import { requiresAccessCode } from "../cases/access-codes.ts";
import { actorFor } from "../cases/actor.ts";
import { loadRequirementSpec } from "../cases/catalog.ts";
import { loadCase } from "../cases/load-state.ts";
import {
  type CaseHeading,
  caseFacts,
  participantHeading,
  readCaseHeading,
} from "../cases/summary.ts";
import { activeMembers } from "../members.ts";
import type { ServiceDeps } from "../registry/definition.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

import { readAs, splitFacts } from "./landing.ts";

/**
 * The Decision a used link recorded, as `d`, joined to its `magic_links l` and their `assignments
 * a`: the first by its recipient on its Requirement at or after the link's use, since its entry's
 * instant is never earlier (service D-17). Both used-link pages read it so.
 */
const linkDecision = sql`LEFT JOIN LATERAL (
    SELECT id, actor_id, on_behalf_of_actor_id, outcome, rationale, occurred_at, evidence_ids FROM decisions
     WHERE case_requirement_id = a.case_requirement_id AND actor_id = l.actor_id AND occurred_at >= l.used_at
     ORDER BY occurred_at, id LIMIT 1) d ON true`;

/**
 * A used link's page and the page after a decision say whose request it was, its Case, and the
 * Decision the link recorded, addressed to its recipient. The page after a decision also says what
 * happens next, the reason given unless a sentence there already carries it, as a Return's does,
 * and the facts. Read under the recipient's session; nothing once they are no longer an active
 * Member, or their Assignment is out of their sight.
 */
export interface UsedLinkView {
  recipient: string;
  case: CaseHeading;
  /** "You chose Approve on 27 September 2026.", when the Decision is found. */
  decided?: string;
  /** The Case's end, or each Requirement still to be worked with who it waits on. */
  next: { ended?: string; open: { name: string; explanation: string }[] };
  reason?: string;
  /** The key few facts the decision was made on, then every other, as the page before showed them. */
  facts: { label: string; value: string }[];
  moreFacts: { label: string; value: string }[];
}

/** What happens next, as the evaluation says it to the reader. */
function nextOf(evaluation: ReturnType<typeof evaluate>): UsedLinkView["next"] {
  if (evaluation.ended) return { ended: evaluation.blockers[0] ?? "", open: [] };
  return {
    open: evaluation.requirements
      .filter((r) => isPending(r.status))
      .map((r) => ({ name: r.name, explanation: explanationWithDue(r) })),
  };
}

/**
 * Whether a Return sentence of a Requirement still to be worked quotes the reason of `decisionId`,
 * as the engine records whose reason each quotes, so the page does not say it twice.
 */
function quotedNext(
  state: Parameters<typeof explanationsOf>[0],
  evaluation: ReturnType<typeof evaluate>,
  now: Date,
  reader: string,
  decisionId: string | null,
): boolean {
  if (evaluation.ended || !decisionId) return false;
  const parts = explanationsOf(state, now, reader);
  return evaluation.requirements
    .filter((r) => isPending(r.status))
    .some((r) => parts.get(r.id)?.returns.some((x) => x.decisionId === decisionId));
}

export async function emailUsedLink(
  deps: ServiceDeps,
  used: { organizationId: string; actorId: string; linkId: string },
): Promise<UsedLinkView | ParticipantUsedView | undefined> {
  const { actorId } = used;
  const bound = await linkSession(deps.db, {
    organization_id: used.organizationId,
    actor_id: actorId,
  });
  if (bound?.kind === "external_participant") return participantUsedLink(deps, used, bound.session);
  const session = { organizationId: used.organizationId, actorId };
  const [member] = await withSession(deps.db, session, (tx) => activeMembers(tx, [actorId]));
  if (!member) return undefined;
  const actor = { id: actorId, kind: "member" as const, displayName: member.display_name };
  return readAs(deps, { session, actor }, "email-used-link", async (ctx) => {
    const { tx, now } = ctx;
    const target = await one<{
      case_id: string;
      decision_id: string | null;
      actor_id: string | null;
      on_behalf_of_actor_id: string | null;
      outcome: string | null;
      rationale: string | null;
      occurred_at: Date | null;
    }>(
      tx,
      sql`SELECT a.case_id, d.id AS decision_id, d.actor_id, d.on_behalf_of_actor_id, d.outcome,
                 d.rationale, d.occurred_at
            FROM magic_links l JOIN assignments a ON a.id = l.assignment_id ${linkDecision}
           WHERE l.id = ${used.linkId} AND l.used_at IS NOT NULL`,
    );
    if (!target) return undefined;
    const loaded = await loadCase(ctx, { caseId: target.case_id });
    const { actor_id: by, outcome, occurred_at: at } = target;
    const evaluation = evaluate(loaded.state, now, actorFor(ctx, loaded.row.project_id), actorId);
    const next = nextOf(evaluation);
    const quoted = quotedNext(loaded.state, evaluation, now, actorId, target.decision_id);
    const reason = quoted ? undefined : target.rationale || undefined;
    return {
      recipient: member.display_name,
      case: await readCaseHeading(tx, target.case_id),
      next,
      ...(reason ? { reason } : {}),
      ...splitFacts(await caseFacts(tx, loaded), loaded),
      ...(by && outcome && at
        ? {
            decided: decisionSentence(
              loaded.state.names.actors,
              {
                actorId: by,
                deciderId: target.on_behalf_of_actor_id ?? by,
                outcome,
                at: new Date(at),
              },
              actorId,
              loaded.state.calendar?.timeZone,
            ),
          }
        : {}),
    };
  });
}

/**
 * A participant's used link (2; wave 7, outside O21): the Case's title for their Party, its Process
 * and number, what they did and when in their words, the files they sent, and where it stands now;
 * a new link is offered only when it needs them again.
 */
interface ParticipantUsedView {
  recipient: string;
  title: string | null;
  /** "Subaward monitoring, Case 4" */
  caseLine: string;
  /** "You sent Quarter 2 reports on 22 October 2026." */
  decided?: string;
  /** "Kettle Basin is looking at it. …" */
  standing?: string;
  /** Their own files the Decision cited, by the name of each version sent. */
  files: string[];
  /** Whether something is open for them again, so the page offers a new link. */
  again: boolean;
  /**
   * Its ask needs an access code, which a used link can no longer take, so the page says only that
   * it was used and offers a new link, which goes to the address alone (review S4; the closed-link
   * rule of D-17).
   */
  held?: true;
}

/**
 * A participant's used link (2): read under the System's session, and nothing but what their page
 * allowlists: the Case's name and number, the Requirement's name, their Decision, their own files,
 * and whether it was accepted or needs them again.
 */
async function participantUsedLink(
  deps: ServiceDeps,
  used: { actorId: string; linkId: string },
  session: BoundSession,
): Promise<ParticipantUsedView | undefined> {
  return withSession(deps.db, session, async (tx) => {
    const target = await one<{
      case_id: string;
      case_requirement_id: string;
      display_name: string;
      organization: string;
      decision_id: string | null;
      occurred_at: Date | null;
      evidence_ids: string[] | null;
      zone: string | null;
    }>(
      tx,
      sql`SELECT a.case_id, a.case_requirement_id, x.display_name, o.name AS organization, d.id AS decision_id,
                 d.occurred_at, d.evidence_ids, k.calendar->>'timeZone' AS zone FROM magic_links l
            JOIN assignments a ON a.id = l.assignment_id JOIN actors x ON x.id = l.actor_id JOIN cases k ON k.id = a.case_id
            JOIN organizations o ON o.id = k.organization_id
            ${linkDecision}
           WHERE l.id = ${used.linkId} AND l.used_at IS NOT NULL`,
    );
    if (!target) return undefined;
    const spec = await loadRequirementSpec(tx, target.case_requirement_id);
    if (requiresAccessCode(spec))
      return {
        recipient: target.display_name,
        title: null,
        caseLine: "",
        files: [],
        again: true,
        held: true as const,
      };
    const heading = await participantHeading(tx, target.case_id, used.actorId);
    const again = !!(await one(
      tx,
      sql`SELECT 1 FROM assignments WHERE case_requirement_id = ${target.case_requirement_id}
            AND status = 'open' AND assignee_actor_id = ${used.actorId}`,
    ));
    const accepted = !!(await one(
      tx,
      sql`SELECT 1 FROM notifications n JOIN assignments a ON a.id = n.assignment_id
           WHERE n.actor_id = ${used.actorId} AND n.kind = 'accepted' AND a.case_requirement_id = ${target.case_requirement_id}`,
    ));
    const files = await sentFiles(tx, target.evidence_ids ?? [], used.actorId);
    return {
      recipient: target.display_name,
      title: heading.title,
      caseLine: caseLine(heading.processName, heading.number),
      ...usedSaid(target, spec, again ? "again" : accepted ? "accepted" : "reviewing"),
      files,
      again,
    };
  });
}

/** What a participant's used link says they did and where it stands, once their Decision is found. */
function usedSaid(
  target: { organization: string; occurred_at: Date | null; zone: string | null },
  spec: Requirement | undefined,
  state: "reviewing" | "accepted" | "again",
): Pick<ParticipantUsedView, "decided" | "standing"> {
  if (!target.occurred_at) return {};
  return {
    decided: participantPage.did(
      spec?.name ?? "it",
      spec?.kind === "acknowledgement",
      formatDate(new Date(target.occurred_at), target.zone ?? undefined),
    ),
    standing: participantPage.standing(target.organization, state),
  };
}

/** The files a participant's Decision cited that they added, by the name of each version sent. */
async function sentFiles(tx: Tx, evidenceIds: string[], actorId: string): Promise<string[]> {
  if (!evidenceIds.length) return [];
  const found = await rows<{ original_name: string }>(
    tx,
    sql`SELECT dv.original_name FROM evidence e
          JOIN document_versions dv ON dv.id = e.document_version_id
          JOIN case_history h ON h.id = e.history_id
         WHERE e.id = ANY(${uuidArray(evidenceIds)}) AND h.actor_id = ${actorId}
         ORDER BY e.created_at, e.id`,
  );
  return found.map((f) => f.original_name);
}

/**
 * What the page of a link that does not open shows beside its heading: the Organization the link
 * belongs to, and for a used link only, `UsedLinkView`. The holder of a used link is its recipient,
 * and the page already says it was used; an expired or revoked link shows nothing more. Nothing for
 * an unknown link.
 */
export interface RejectedLinkView {
  organization: string;
  used?: UsedLinkView | ParticipantUsedView;
}

export async function emailRejectedLink(
  deps: ServiceDeps,
  rejected: Extract<Resolved, { ok: false }>,
): Promise<RejectedLinkView | undefined> {
  const { organizationId, actorId, linkId, reason } = rejected;
  if (!organizationId) return undefined;
  const organization = await withSession(deps.db, { organizationId }, (tx) =>
    one<{ name: string }>(tx, sql`SELECT name FROM organizations WHERE id = ${organizationId}`),
  );
  if (!organization) return undefined;
  const shown =
    reason === "used" && actorId && linkId
      ? await emailUsedLink(deps, { organizationId, actorId, linkId })
      : undefined;
  return { organization: organization.name, ...(shown ? { used: shown } : {}) };
}
