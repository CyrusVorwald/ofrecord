import {
  decisionEvidenceIds,
  decisionSentence,
  evaluate,
  formatDateTime,
  preview,
} from "@ofrecord/engine";
import type { CommentRow, RequirementEvaluation } from "@ofrecord/schemas";
import { mentionIds } from "@ofrecord/schemas/comment-markdown";
import { threads } from "@ofrecord/schemas/comment-text";
import { EMAIL_UPLOAD_MAX_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import type { Resolved, ResolvedLink } from "../auth/magic-links.ts";
import { actorFor } from "../cases/actor.ts";
import { RequirementCatalog } from "../cases/catalog.ts";
import { evidenceItems } from "../cases/evidence-items.ts";
import { loadCase } from "../cases/load-state.ts";
import { requiresSignIn } from "../cases/sign-in.ts";
import { type CaseHeading, caseFacts, readCaseHeading } from "../cases/summary.ts";
import { columnsAsOf, commentsAt, createdBy } from "../comments/reads.ts";
import { signedFile } from "../documents/files.ts";
import { activeMembers } from "../members.ts";
import { runInContext } from "../registry/context.ts";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { one, rows, type Tx, withSession } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { isUuid } from "../text.ts";

/**
 * The read model of the emailed page (docs/product-principles.md, 3 and 5): one screen with the
 * Case summary, what the Requirement needs and why, what it is still missing, why this person may
 * act (principle 8), the Evidence to look at, and one button per Outcome, or the reason this person
 * cannot decide now. Built under the link's own session from the same evaluation the app uses,
 * addressed to the link's recipient, so nothing is refused at decision time that was not shown.
 * The page needs the link's secret for the sign-in return address, so it is passed in; the
 * service never stores it.
 */
export interface LandingView {
  link: { id: string; expiresAt: Date };
  recipient: {
    actorId: string;
    name: string;
    email: string;
    /** Why this person may act, from the engine: "You hold the Approver role in Purchasing." */
    whyYouMayAct?: string;
  };
  organization: { name: string; slug: string };
  case: CaseHeading & {
    id: string;
    facts: { label: string; value: string }[];
    /** The sentence saying how the Case ended, when it has. */
    ended?: string;
  };
  requirement: {
    id: string;
    name: string;
    kind: string;
    description?: string;
    whyRequired: string;
    /**
     * The engine's explanation, addressed to the recipient, without the sentences for missing
     * Evidence, which `missing` lists: who it waits on.
     */
    explanation: string;
    status: string;
    /** The engine's sentence for the deadline, when the Requirement has one still to meet. */
    due?: string;
    overdue: boolean;
    /** Everyone else this Requirement waits on, by name. */
    waitingOn: string[];
    /** The engine's sentences for Evidence the Requirement still needs; empty when nothing is missing. */
    missing: string[];
  };
  /**
   * The Evidence a decision cites, as `get-case` gives it (`decision_evidence_ids`), in that order:
   * every current item, those bound toward no Requirement first, then by Requirement.
   */
  evidence: {
    id: string;
    /** The Document's or the Form's name. */
    label: string;
    kind: "document" | "form_response";
    /** The item's `version_text`: "Version 2, replaces version 1". */
    version?: string;
    /** The item's `file_text`: "PDF, 240 KB". */
    file?: string;
    towardName?: string;
    downloadable: boolean;
    /** The intake Form response, whose answers are the Case's facts. */
    inFacts: boolean;
  }[];
  /** The Requirement's Outcomes, when this person may decide it, and the reason field's help. */
  outcomes: RequirementEvaluation["outcomes"];
  reasonHelp: string;
  /**
   * Adding a file the Requirement asks for: `allowed` when the evaluation lets this person add a
   * file toward it now, and the types it accepts, as the evaluation gives them.
   */
  upload: {
    allowed: boolean;
    accepts: RequirementEvaluation["evidence"]["accepts"];
    maxBytes: number;
  };
  /**
   * The case's discussion: its latest 20 threads, oldest first, each reply under its comment, and
   * how many comments the threads left out hold. `names` names everyone the comments mention.
   */
  comments: LandingComment[];
  earlier: number;
  names: Record<string, string>;
  /** Whether this person may comment here: with `project.write`, under the link's own rule. */
  mayComment: boolean;
  /** Why this person cannot decide now, in the engine's words; absent when they can. */
  cannotDecide?: string;
  signIn: {
    required: boolean;
    satisfied: boolean;
    /** The name of whoever is signed in on this browser when it is someone else. */
    wrongActorName?: string;
    href: string;
  };
}

export interface LandingComment {
  id: string;
  author: string;
  /** "26 September 2026, 14:05 UTC" */
  at: string;
  /** The markdown, or null once deleted. */
  body: string | null;
  /** Who deleted it, when that was not its author. */
  deletedBy?: string;
  replies: LandingComment[];
}

const THREADS = 20;

/**
 * The latest 20 threads on the case as it is now, read in SQL: the newest top-level comments and
 * their replies; `earlier` counts the comments left out.
 */
async function latestThreads(tx: Tx, caseId: string, now: Date) {
  const top = sql`SELECT id FROM comments WHERE case_id = ${caseId} AND parent_comment_id IS NULL AND ${createdBy(now)}
                   ORDER BY created_at DESC, id DESC LIMIT ${THREADS}`;
  const all = await rows<z.input<typeof CommentRow>>(
    tx,
    sql`SELECT ${columnsAsOf(now)} FROM ${commentsAt(now)}
         WHERE case_id = ${caseId} AND ${createdBy(now)} AND (id IN (${top}) OR parent_comment_id IN (${top}))
         ORDER BY created_at, id`,
  );
  const total = await one<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM comments WHERE case_id = ${caseId} AND ${createdBy(now)}`,
  );
  const named = all.flatMap((c) => [
    c.author_actor_id,
    ...(c.deleted_by_actor_id ? [c.deleted_by_actor_id] : []),
    ...(c.body ? mentionIds(c.body) : []),
  ]);
  const names = Object.fromEntries(
    (
      await rows<{ id: string; display_name: string }>(
        tx,
        sql`SELECT id, display_name FROM actors WHERE id = ANY(${uuidArray([...new Set(named)])})`,
      )
    ).map((a) => [a.id, a.display_name]),
  );
  const nameOf = (id: string) => names[id] ?? "Someone";
  const item = (c: (typeof all)[number]): LandingComment => ({
    id: c.id,
    author: nameOf(c.author_actor_id),
    at: formatDateTime(new Date(c.created_at)),
    body: c.body,
    ...(c.deleted_by_actor_id && c.deleted_by_actor_id !== c.author_actor_id
      ? { deletedBy: nameOf(c.deleted_by_actor_id) }
      : {}),
    replies: [],
  });
  return {
    comments: threads(all).map((t) => ({ ...item(t.comment), replies: t.replies.map(item) })),
    earlier: (total?.n ?? 0) - all.length,
    names,
  };
}

/** The link's own Actor on channel email, reading under the link's session. */
const readAs = <T>(
  deps: ServiceDeps,
  link: ResolvedLink,
  operation: string,
  fn: (ctx: OperationContext) => Promise<T>,
): Promise<T> =>
  runInContext(
    deps,
    { session: link.session, actor: link.actor, channel: "email" },
    { auditSubject: { kind: "operation", detail: { operation } } },
    fn,
  );

export async function emailLanding(
  deps: ServiceDeps,
  link: ResolvedLink,
  secret: string,
  signedInAs: string | undefined,
): Promise<LandingView> {
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  return readAs(deps, link, "email-landing", async (ctx) => {
    const { tx, now } = ctx;
    const actor = actorFor(ctx, link.projectId);
    const loaded = await loadCase(tx, { caseId: link.caseId, projectId: link.projectId });
    const evaluation = evaluate(loaded.state, now, actor, link.actor.id);
    const requirement = evaluation.requirements.find((r) => r.id === link.requirementId);
    if (!requirement) throw new Error("The link's requirement is not on its case.");
    const names = loaded.state.names.actors;
    const spec = RequirementCatalog.of(loaded.definition, loaded.state.changes).spec(
      link.requirementId,
    );

    const heading = await readCaseHeading(tx, loaded.row.id);
    const requirementNames = new Map(evaluation.requirements.map((r) => [r.id, r.name]));
    const items = new Map(
      (await evidenceItems(ctx, { caseId: link.caseId, state: loaded.state, asOf: null })).map(
        (e) => [e.id, e],
      ),
    );
    const evidence = decisionEvidenceIds(loaded.state).flatMap((id) => items.get(id) ?? []);

    const decide = evaluation.actions.find(
      (a) => a.command === "decide" && a.requirementId === link.requirementId,
    );
    const outcomes = decide ? requirement.outcomes : [];
    const cannotDecide = decide ? undefined : whyNot(loaded.state, requirement, actor, now);

    const required = requiresSignIn(deps.defaults, spec);
    const signInSatisfied = !required || signedInAs === link.actor.id;

    const upload = {
      allowed:
        signInSatisfied &&
        evaluation.actions.some(
          (a) => a.command === "add-evidence" && a.requirementId === link.requirementId,
        ),
      accepts: requirement.evidence.accepts,
      maxBytes: EMAIL_UPLOAD_MAX_BYTES,
    };
    const params = new URLSearchParams({
      organization: link.organization.slug,
      return_to: `/email/${secret}`,
      login_hint: link.email,
    });
    return {
      link: { id: link.id, expiresAt: link.expiresAt },
      recipient: {
        actorId: link.actor.id,
        name: link.actor.displayName,
        email: link.email,
        ...(requirement.whyYouMayAct ? { whyYouMayAct: requirement.whyYouMayAct } : {}),
      },
      organization: { name: link.organization.name, slug: link.organization.slug },
      case: {
        id: loaded.row.id,
        ...heading,
        facts: await caseFacts(tx, loaded),
        ...(evaluation.ended && evaluation.blockers[0] ? { ended: evaluation.blockers[0] } : {}),
      },
      requirement: {
        id: requirement.id,
        name: requirement.name,
        kind: requirement.kind,
        ...(spec?.description ? { description: spec.description } : {}),
        whyRequired: requirement.whyRequired,
        explanation: without(requirement.explanation, requirement.evidence.missing),
        status: requirement.status,
        ...(requirement.dueSentence ? { due: requirement.dueSentence } : {}),
        overdue: requirement.overdue,
        waitingOn: requirement.waitingOn
          .filter((id) => id !== link.actor.id)
          .map((id) => names[id] ?? "Someone"),
        missing: requirement.evidence.missing,
      },
      // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
      evidence: evidence.map((e) => {
        const towardName = e.requirement_id ? requirementNames.get(e.requirement_id) : undefined;
        return {
          id: e.id,
          kind: e.kind as "document" | "form_response",
          label:
            e.kind === "document"
              ? (e.document_name ?? "Document")
              : (e.form_name ?? "Form response"),
          ...(e.version_text ? { version: e.version_text } : {}),
          ...(e.file_text ? { file: e.file_text } : {}),
          ...(towardName ? { towardName } : {}),
          downloadable: e.kind === "document" && e.document_id !== null,
          inFacts:
            e.form_response_id !== null &&
            e.form_response_id === loaded.row.intake_form_response_id,
        };
      }),
      outcomes,
      reasonHelp: requirement.reasonHelp,
      upload,
      ...(await latestThreads(tx, link.caseId, now)),
      mayComment: ctx.permissions.project(link.projectId).has("project.write"),
      ...(cannotDecide ? { cannotDecide } : {}),
      signIn: {
        required,
        satisfied: signInSatisfied,
        ...(signedInAs && signedInAs !== link.actor.id && names[signedInAs]
          ? { wrongActorName: names[signedInAs] }
          : {}),
        href: `/auth/sign-in?${params.toString()}`,
      },
    };
  });
}

/**
 * The explanation less the sentences the page shows on their own. Each sentence goes wherever it
 * stands, and the spaces left behind collapse to one and trim.
 */
export function without(explanation: string, sentences: readonly string[]): string {
  return sentences
    .reduce((text, m) => text.replace(m, ""), explanation)
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The engine's own refusal for this person deciding now. An Outcome that needs no Evidence is
 * tried with a placeholder rationale, so the sentence names the real obstacle: who may decide,
 * what it waits for, or that the Case has ended.
 */
function whyNot(
  state: Parameters<typeof preview>[0],
  requirement: Pick<RequirementEvaluation, "id" | "outcomes">,
  actor: Parameters<typeof preview>[2],
  now: Date,
): string | undefined {
  const outcome =
    requirement.outcomes.find((o) => o.effect !== "satisfies") ?? requirement.outcomes[0];
  const tried = preview(
    state,
    {
      command: "decide",
      requirementId: requirement.id,
      decisionId: "00000000-0000-7000-8000-000000000000",
      outcome: outcome?.name ?? "",
      rationale: "-",
    },
    actor,
    now,
  );
  return tried.ok ? undefined : tried.refusal.message;
}

/**
 * A used link's page and the page after a decision say whose request it was, its Case, and the
 * Decision the link recorded, addressed to its recipient. Read under the recipient's session;
 * nothing once they are no longer an active Member, or their Assignment is out of their sight.
 */
export interface UsedLinkView {
  recipient: string;
  case: CaseHeading;
  /** "You chose Approve on 27 September 2026.", when the Decision is found. */
  decided?: string;
}

export async function emailUsedLink(
  deps: ServiceDeps,
  used: { organizationId: string; actorId: string; assignmentId: string; at: Date },
): Promise<UsedLinkView | undefined> {
  const { actorId } = used;
  const session = { organizationId: used.organizationId, actorId };
  const [member] = await withSession(deps.db, session, (tx) => activeMembers(tx, [actorId]));
  if (!member) return undefined;
  const actor = { id: actorId, kind: "member" as const, displayName: member.display_name };
  return runInContext(
    deps,
    { session, actor, channel: "email" },
    { auditSubject: { kind: "operation", detail: { operation: "email-used-link" } } },
    async ({ tx }) => {
      const target = await one<{ case_id: string; case_requirement_id: string }>(
        tx,
        sql`SELECT case_id, case_requirement_id FROM assignments WHERE id = ${used.assignmentId}`,
      );
      if (!target) return undefined;
      const loaded = await loadCase(tx, { caseId: target.case_id });
      // The Decision recorded when the link was used: its entry's instant is never earlier.
      const decided = await one<{
        actor_id: string;
        on_behalf_of_actor_id: string | null;
        outcome: string;
        occurred_at: Date;
      }>(
        tx,
        sql`SELECT actor_id, on_behalf_of_actor_id, outcome, occurred_at FROM decisions
             WHERE case_requirement_id = ${target.case_requirement_id} AND actor_id = ${actorId}
               AND occurred_at >= ${used.at}
             ORDER BY occurred_at, id LIMIT 1`,
      );
      return {
        recipient: member.display_name,
        case: await readCaseHeading(tx, target.case_id),
        ...(decided
          ? {
              decided: decisionSentence(
                loaded.state.names.actors,
                {
                  actorId: decided.actor_id,
                  deciderId: decided.on_behalf_of_actor_id ?? decided.actor_id,
                  outcome: decided.outcome,
                  at: new Date(decided.occurred_at),
                },
                actorId,
              ),
            }
          : {}),
      };
    },
  );
}

/**
 * What the page of a link that does not open shows beside its heading: the Organization the link
 * belongs to, and for a used link only, `UsedLinkView`. The holder of a used link is its recipient,
 * and the page already says it was used; an expired or revoked link shows nothing more. Nothing for
 * an unknown link.
 */
export interface RejectedLinkView {
  organization: string;
  used?: UsedLinkView;
}

export async function emailRejectedLink(
  deps: ServiceDeps,
  rejected: Extract<Resolved, { ok: false }>,
): Promise<RejectedLinkView | undefined> {
  const { organizationId, actorId, used } = rejected;
  if (!organizationId) return undefined;
  const organization = await withSession(deps.db, { organizationId }, (tx) =>
    one<{ name: string }>(tx, sql`SELECT name FROM organizations WHERE id = ${organizationId}`),
  );
  if (!organization) return undefined;
  const shown =
    used && actorId ? await emailUsedLink(deps, { organizationId, actorId, ...used }) : undefined;
  return { organization: organization.name, ...(shown ? { used: shown } : {}) };
}

/** A fresh signed download address for one Document Evidence item on the link's Case, or null. */
export async function emailEvidenceUrl(
  deps: ServiceDeps,
  link: ResolvedLink,
  evidenceId: string,
): Promise<string | null> {
  if (!isUuid(evidenceId)) return null;
  return readAs(deps, link, "email-evidence-url", async (ctx) => {
    const bound = await one<{ file_id: string }>(
      ctx.tx,
      sql`SELECT dv.file_id
            FROM evidence e
            JOIN document_versions dv ON dv.id = e.document_version_id
           WHERE e.id = ${evidenceId} AND e.case_id = ${link.caseId} AND e.kind = 'document'`,
    );
    return bound ? ((await signedFile(ctx, bound.file_id))?.url ?? null) : null;
  });
}
