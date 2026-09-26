import type { Db } from "@ofrecord/db";
import { evaluate, isWorkable, preview } from "@ofrecord/engine";
import type { Ports } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import type { ResolvedLink } from "../auth/magic-links.ts";
import { loadCase } from "../cases/load-state.ts";
import { loadRequirementSpec, requiresSignIn } from "../cases/sign-in.ts";
import { caseSummary } from "../cases/summary.ts";
import { DOWNLOAD_TTL_SECONDS } from "../documents/index.ts";
import { effectivePermissions } from "../permissions.ts";
import type { ServiceDefaults } from "../registry/definition.ts";
import { one, rows, type Tx, withSession } from "../session/index.ts";
import { isUuid } from "../text.ts";
import { EMAIL_UPLOAD_MAX_BYTES } from "./attach.ts";

/**
 * The read model of the emailed page (docs/product-principles.md, 3 and 5): one screen with the
 * Case summary, what the Requirement needs and why, what it is still missing, why this person may
 * act (principle 8), the Evidence to look at, and one button per Outcome, or the reason this person
 * cannot decide now. Built under the link's own session from
 * the same evaluation the app uses, so nothing is refused at decision time that was not shown.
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
  case: {
    id: string;
    number: number;
    processName: string;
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
    explanation: string;
    status: string;
    dueAt?: Date;
    overdue: boolean;
    /** Everyone else this Requirement waits on, by name. */
    waitingOn: string[];
    /** The engine's sentences for Evidence the Requirement still needs; empty when nothing is missing. */
    missing: string[];
  };
  /** Every current Evidence item on the Case, which a decision here cites. */
  evidence: {
    id: string;
    label: string;
    kind: "document" | "form_response";
    towardName?: string;
    downloadable: boolean;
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

export async function emailLanding(
  deps: { db: Db; defaults: ServiceDefaults },
  link: ResolvedLink,
  secret: string,
  signedInAs: string | undefined,
  now: Date,
): Promise<LandingView> {
  return withSession(deps.db, link.session, async (tx) => {
    const permissions = await effectivePermissions(tx, link.actor.id);
    const actor = {
      id: link.actor.id,
      kind: link.actor.kind,
      permissions: [...permissions.project(link.projectId)],
    };
    const loaded = await loadCase(tx, { caseId: link.caseId, projectId: link.projectId });
    const evaluation = evaluate(loaded.state, now, actor);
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
    const requirementNames = new Map(evaluation.requirements.map((r) => [r.id, r.name]));
    const evidence = await rows<{
      id: string;
      kind: "document" | "form_response";
      requirement_id: string | null;
      role: string | null;
      document_name: string | null;
      document_type_slug: string | null;
      version_number: number | null;
      form_name: string | null;
    }>(
      tx,
      sql`SELECT e.id, e.kind, cr.requirement_id, e.role, d.name AS document_name, d.document_type_slug, dv.version_number, f.name AS form_name
            FROM evidence e
            LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
            LEFT JOIN document_versions dv ON dv.id = e.document_version_id
            LEFT JOIN documents d ON d.id = dv.document_id
            LEFT JOIN form_responses fr ON fr.id = e.form_response_id
            LEFT JOIN form_versions fv ON fv.id = fr.form_version_id
            LEFT JOIN forms f ON f.id = fv.form_id
           WHERE e.case_id = ${link.caseId}
             AND NOT EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id)
           ORDER BY e.id`,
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
      entries
        .filter(
          (entry) =>
            toward.filter(
              (e) =>
                e.document_type_slug === entry.type &&
                (entry.role === undefined || e.role === entry.role),
            ).length < (entry.min ?? 1),
        )
        .map((e) => e.type),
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
        number: loaded.row.number,
        ...summary,
        ...(evaluation.ended ? { ended: evaluation.blockers[0] ?? "This case has ended." } : {}),
      },
      requirement: {
        id: requirement.id,
        name: requirement.name,
        kind: requirement.kind,
        ...(spec?.description ? { description: spec.description } : {}),
        whyRequired: requirement.whyRequired,
        explanation: requirement.explanation,
        status: requirement.status,
        ...(requirement.dueAt ? { dueAt: new Date(requirement.dueAt) } : {}),
        overdue: requirement.overdue,
        waitingOn: requirement.waitingOn
          .filter((id) => id !== link.actor.id)
          .map((id) => names[id] ?? id),
        missing: requirement.evidence.missing,
      },
      evidence: evidence.map((e) => {
        const towardName = e.requirement_id ? requirementNames.get(e.requirement_id) : undefined;
        return {
          id: e.id,
          kind: e.kind,
          label:
            e.kind === "document"
              ? `${e.document_name ?? "Document"}, version ${e.version_number ?? 1}`
              : (e.form_name ?? "Form response"),
          ...(towardName ? { towardName } : {}),
          downloadable: e.kind === "document",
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
            FROM role_grants rg
            JOIN roles r ON r.id = rg.role_id
            JOIN members m ON m.id = rg.member_id
            LEFT JOIN projects p ON p.id = rg.project_id
           WHERE m.actor_id = ${link.actor.id} AND rg.revoked_at IS NULL AND r.name = ${policy.role}
             AND (rg.project_id IS NULL OR rg.project_id = ${link.projectId})
           ORDER BY rg.project_id NULLS LAST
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

/** A fresh signed download address for one Document Evidence item on the link's Case, or null. */
export async function emailEvidenceUrl(
  deps: { db: Db; ports: Ports },
  link: ResolvedLink,
  evidenceId: string,
): Promise<string | null> {
  if (!isUuid(evidenceId)) return null;
  const file = await withSession(deps.db, link.session, (tx) =>
    one<{ storage_key: string; original_name: string }>(
      tx,
      sql`SELECT f.storage_key, f.original_name
            FROM evidence e
            JOIN document_versions dv ON dv.id = e.document_version_id
            JOIN files f ON f.id = dv.file_id
           WHERE e.id = ${evidenceId} AND e.case_id = ${link.caseId} AND e.kind = 'document'`,
    ),
  );
  if (!file) return null;
  return deps.ports.storage.signedDownloadUrl({
    key: file.storage_key,
    ttlSeconds: DOWNLOAD_TTL_SECONDS,
    filename: file.original_name,
  });
}
