import { decisionSentence, dueSentence, evaluate, isWorkable, preview } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import type { Resolved, ResolvedLink } from "../auth/magic-links.ts";
import { actorFor } from "../cases/actor.ts";
import { evidenceItems } from "../cases/evidence-items.ts";
import { type LoadedCase, loadCase } from "../cases/load-state.ts";
import { loadRequirementSpec, requiresSignIn } from "../cases/sign-in.ts";
import { caseSummary } from "../cases/summary.ts";
import { fileText, signedFile } from "../documents/files.ts";
import { activeMembers } from "../members.ts";
import { activeGrants } from "../permissions.ts";
import { recordDisplayNames } from "../records/display-name.ts";
import { runInContext } from "../registry/context.ts";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { one, type Tx, withSession } from "../session/index.ts";
import { isUuid } from "../text.ts";
import { EMAIL_UPLOAD_MAX_BYTES } from "./attach.ts";
import { shortEntries } from "./entries.ts";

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
    /** Why this person may act, in plain words: "You hold the Approver role in Purchasing." */
    whyMayAct: string;
  };
  organization: { name: string; slug: string };
  case: CaseHeading & {
    id: string;
    objectName: string;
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
     * Evidence, which `missing` lists, and for the deadline, which `due` holds: who it waits on.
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
   * Every current Evidence item on the Case, which a decision here cites, in the order the page
   * lists them: those bound toward no Requirement first, then by Requirement in the Case's order.
   */
  evidence: {
    id: string;
    /** The Document's or the Form's name. */
    label: string;
    kind: "document" | "form_response";
    /** "Version 2, replaces version 1", when the Document has more than one Version. */
    version?: string;
    /** "PDF, 240 KB". */
    file?: string;
    towardName?: string;
    downloadable: boolean;
    /** The intake Form response, whose answers are the Case's facts. */
    inFacts: boolean;
  }[];
  outcomes: { name: string; effect: string; rationaleRequired: boolean }[];
  /**
   * Attaching a file the Requirement asks for: `allowed` when it asks for documents, is still to be
   * worked, and this person may add Evidence here now. `missingTypes` are the types still short;
   * `acceptedTypes` every type it asks for.
   */
  upload: {
    allowed: boolean;
    missingTypes: { slug: string; name: string }[];
    acceptedTypes: { slug: string; name: string }[];
    maxBytes: number;
  };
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

/** How a Case is named on the emailed pages: its title, then its Process, number, and start. */
export interface CaseHeading {
  /** The Record's display name (DECISIONS.md, a Record's display name is its first text value). */
  title: string;
  processName: string;
  number: number;
  startedBy: string;
  startedAt: Date;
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
  return readAs(deps, link, "email-landing", async (ctx) => {
    const { tx, now } = ctx;
    const actor = actorFor(ctx, link.projectId);
    const loaded = await loadCase(tx, { caseId: link.caseId, projectId: link.projectId });
    const evaluation = evaluate(loaded.state, now, actor, link.actor.id);
    const requirement = evaluation.requirements.find((r) => r.id === link.requirementId);
    if (!requirement) throw new Error("The link's Requirement is not on its Case.");
    const names = loaded.state.names.actors;
    const assignment = await one<{ case_requirement_id: string; assignee_actor_id: string | null }>(
      tx,
      sql`SELECT case_requirement_id, assignee_actor_id FROM assignments WHERE id = ${link.assignmentId}`,
    );
    if (!assignment) throw new Error("The link's Assignment is not visible.");
    // The same source `consumeMagicLink` reads, so the page and the decision apply one sign-in rule.
    const spec = await loadRequirementSpec(tx, assignment.case_requirement_id);
    const whyMayAct = await whyMayActSentence(tx, link, spec, assignment.assignee_actor_id);

    const summary = await caseSummary(tx, loaded);
    const heading = await caseHeading(tx, loaded, summary.processName);
    const order = new Map(evaluation.requirements.map((r, i) => [r.id, i]));
    const requirementNames = new Map(evaluation.requirements.map((r) => [r.id, r.name]));
    const items = await evidenceItems(ctx, {
      caseId: link.caseId,
      state: loaded.state,
      asOf: null,
    });
    const byId = new Map(items.map((e) => [e.id, e]));
    const evidence = items
      .filter((e) => e.superseded_by_evidence_id === null)
      .sort(
        (a, b) =>
          (a.requirement_id ? (order.get(a.requirement_id) ?? 0) + 1 : 0) -
          (b.requirement_id ? (order.get(b.requirement_id) ?? 0) + 1 : 0),
      );

    const decide = evaluation.actions.find(
      (a) => a.command === "decide" && a.requirementId === link.requirementId,
    );
    const outcomes = decide
      ? requirement.outcomes.map((o) => ({
          name: o.name,
          effect: o.effect,
          rationaleRequired: o.effect !== "satisfies",
        }))
      : [];
    const cannotDecide = decide ? undefined : whyNot(loaded.state, requirement, actor, now);

    const required = requiresSignIn(deps.defaults, spec);
    const wrong = signedInAs !== undefined && signedInAs !== link.actor.id;
    const signInSatisfied = !required || signedInAs === link.actor.id;

    // What the Requirement asks for by type, and what is still short, counted as the engine does.
    const typeName = (slug: string) => loaded.state.names.documentTypes[slug] ?? slug;
    const entries = spec?.requires?.documents ?? [];
    const toward = evidence.filter(
      (e) => e.kind === "document" && e.requirement_id === link.requirementId,
    );
    const unique = (slugs: string[]) =>
      [...new Set(slugs)].map((slug) => ({ slug, name: typeName(slug) }));
    const acceptedTypes = unique(entries.map((e) => e.type));
    const missingTypes = unique(
      shortEntries(
        entries,
        toward.map((e) => ({ type: e.document_type_slug, role: e.role })),
      ).map((e) => e.type),
    );
    const upload = {
      allowed:
        acceptedTypes.length > 0 &&
        signInSatisfied &&
        isWorkable(requirement.status) &&
        evaluation.actions.some((a) => a.command === "add-evidence"),
      missingTypes,
      acceptedTypes,
      maxBytes: EMAIL_UPLOAD_MAX_BYTES,
    };
    const params = new URLSearchParams({
      organization: link.organization.slug,
      return_to: `/email/${secret}`,
      login_hint: link.email,
    });
    // The deadline gets its own line on the page, so the explanation leaves its sentence out.
    const due =
      requirement.dueAt && isWorkable(requirement.status)
        ? dueSentence(new Date(requirement.dueAt), now)
        : undefined;
    return {
      link: { id: link.id, expiresAt: link.expiresAt },
      recipient: {
        actorId: link.actor.id,
        name: link.actor.displayName,
        email: link.email,
        whyMayAct,
      },
      organization: { name: link.organization.name, slug: link.organization.slug },
      case: {
        id: loaded.row.id,
        ...heading,
        objectName: summary.objectName,
        facts: summary.facts,
        ...(evaluation.ended ? { ended: evaluation.blockers[0] ?? "This case has ended." } : {}),
      },
      requirement: {
        id: requirement.id,
        name: requirement.name,
        kind: requirement.kind,
        ...(spec?.description ? { description: spec.description } : {}),
        whyRequired: requirement.whyRequired,
        explanation: without(requirement.explanation, [
          ...requirement.evidence.missing,
          ...(due ? [due] : []),
        ]),
        status: requirement.status,
        ...(due ? { due } : {}),
        overdue: requirement.overdue,
        waitingOn: requirement.waitingOn
          .filter((id) => id !== link.actor.id)
          .map((id) => names[id] ?? id),
        missing: requirement.evidence.missing,
      },
      evidence: evidence.map((e) => {
        const towardName = e.requirement_id ? requirementNames.get(e.requirement_id) : undefined;
        const replaced = e.supersedes_evidence_id ? byId.get(e.supersedes_evidence_id) : undefined;
        const n = e.version_number;
        const version =
          n !== null && (n > 1 || e.current_version_id !== e.document_version_id)
            ? `Version ${n}${replaced?.document_id === e.document_id && replaced?.version_number ? `, replaces version ${replaced.version_number}` : ""}`
            : undefined;
        return {
          id: e.id,
          kind: e.kind as "document" | "form_response",
          label:
            e.kind === "document"
              ? (e.document_name ?? "Document")
              : (e.form_name ?? "Form response"),
          ...(version ? { version } : {}),
          ...(e.content_type && e.size_bytes !== null
            ? { file: fileText(e.content_type, e.size_bytes) }
            : {}),
          ...(towardName ? { towardName } : {}),
          downloadable: e.kind === "document" && e.document_id !== null,
          inFacts:
            e.form_response_id !== null &&
            e.form_response_id === loaded.row.intake_form_response_id,
        };
      }),
      outcomes,
      upload,
      ...(cannotDecide ? { cannotDecide } : {}),
      signIn: {
        required,
        satisfied: signInSatisfied,
        ...(wrong && signedInAs ? { wrongActorName: names[signedInAs] ?? "someone else" } : {}),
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

/** The Case's heading as the emailed pages show it, read under the caller's session. */
export async function caseHeading(
  tx: Tx,
  loaded: Pick<LoadedCase, "row" | "state">,
  processName: string,
): Promise<CaseHeading> {
  const titleOf = await recordDisplayNames(tx, [loaded.row], null);
  return {
    title: titleOf(loaded.row),
    processName,
    number: loaded.row.number,
    startedBy: loaded.state.names.actors[loaded.row.created_by_actor_id] ?? "Someone",
    startedAt: new Date(loaded.row.started_at),
  };
}

/**
 * Why this person may act on the Requirement, from its assignment policy and the person's grants:
 * named on it, holding its Role in the Project or across the Organization, or assigned it directly.
 */
async function whyMayActSentence(
  tx: Tx,
  link: ResolvedLink,
  spec: Awaited<ReturnType<typeof loadRequirementSpec>>,
  assigneeActorId: string | null,
): Promise<string> {
  const policy = spec?.assignment;
  if (policy && "members" in policy) return "You are named on this requirement.";
  if (policy && "role" in policy && assigneeActorId === null) {
    const grant = await one<{ project_name: string | null }>(
      tx,
      sql`SELECT p.name AS project_name
            FROM ${activeGrants} LEFT JOIN projects p ON p.id = g.project_id
           WHERE g.actor_id = ${link.actor.id} AND g.role = ${policy.role}
             AND (g.project_id IS NULL OR g.project_id = ${link.projectId})
           ORDER BY g.project_id NULLS LAST
           LIMIT 1`,
    );
    if (grant) {
      return `You hold the ${policy.role} role in ${grant.project_name ?? link.organization.name}.`;
    }
  }
  if (assigneeActorId === link.actor.id) return "This requirement was assigned to you.";
  return "You were asked to act on this requirement.";
}

/**
 * The engine's own refusal for this person deciding now. An Outcome that needs no Evidence is
 * tried with a placeholder rationale, so the sentence names the real obstacle: who may decide,
 * what it waits for, or that the Case has ended.
 */
function whyNot(
  state: Parameters<typeof preview>[0],
  requirement: { id: string; outcomes: { name: string; effect: string }[] },
  actor: Parameters<typeof preview>[2],
  now: Date,
): string {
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
  return tried.ok ? "You cannot record a decision on this now." : tried.refusal.message;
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
      const process = await one<{ name: string }>(
        tx,
        sql`SELECT name FROM processes WHERE id = ${loaded.row.process_id}`,
      );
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
        case: await caseHeading(tx, loaded, process?.name ?? ""),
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
