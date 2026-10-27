import {
  accessCode,
  addedByOrganization,
  addThenDecide,
  caseLine,
  decisionEvidenceIds,
  decisionSentence,
  evaluate,
  explanationWithDue,
  formatDate,
  formatDateTime,
  groupDigits,
  isPending,
  isSatisfying,
  joinNames,
  participantPage,
  preview,
  requesterSummary,
  reviewerSentences,
  withSummary,
} from "@ofrecord/engine";
import type {
  Channel,
  ChecklistLine,
  CheckRunView,
  CommentRow,
  EvidenceCheck,
  EvidenceKind,
  HeldCheck,
  Requirement,
  RequirementEvaluation,
} from "@ofrecord/schemas";
import { mentionIds } from "@ofrecord/schemas/comment-markdown";
import { threads } from "@ofrecord/schemas/comment-text";
import { EMAIL_UPLOAD_MAX_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import {
  linkLife,
  linkRejectionMessages,
  linkSession,
  type Resolved,
  type ResolvedLink,
} from "../auth/magic-links.ts";
import { participantName, proofHolds, requiresAccessCode } from "../cases/access-codes.ts";
import { actorFor } from "../cases/actor.ts";
import { loadRequirementSpec, RequirementCatalog } from "../cases/catalog.ts";
import { evidenceItems } from "../cases/evidence-items.ts";
import { type LoadedCase, loadCase } from "../cases/load-state.ts";
import { type Opener, openAssignments, openEvidence } from "../cases/opens.ts";
import { dueOf } from "../cases/plain-due.ts";
import { requiresSignIn } from "../cases/sign-in.ts";
import {
  type CaseHeading,
  caseFacts,
  keyFactsOf,
  participantHeading,
  readCaseHeading,
} from "../cases/summary.ts";
import { type Candidate, candidates, reopenedBy } from "../checks/asks.ts";
import { type ParticipantReturn, returnedTo } from "../checks/asks-standing.ts";
import { type CaseChecks, caseChecks, withChecks } from "../checks/case-checks.ts";
import { heldCheck, mayHold, raised, standing, unique } from "../checks/hold.ts";
import { storedRun } from "../checks/views.ts";
import { columnsAsOf, commentsAt, createdBy } from "../comments/reads.ts";
import { signedFile } from "../documents/files.ts";
import { ServiceError } from "../errors.ts";
import { activeMembers, actorNames, inviterOf, participantParties } from "../members.ts";
import { systemPermissions } from "../permissions.ts";
import { runInContext } from "../registry/context.ts";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { type BoundSession, one, rows, type Tx, withSession } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { isUuid } from "../text.ts";
import { cantRecipients } from "./comment.ts";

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
  /** "This link works once, until 27 October 2026." */
  link: { id: string; life: string };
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
    /** The key few facts its Process names (`keyFacts`), else the first four, in that order. */
    facts: { label: string; value: string }[];
    /** Every other fact, which the page folds under them and a card leaves to OfRecord. */
    moreFacts: { label: string; value: string }[];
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
    /**
     * What must be true before a decision completes it, the same lines the web app shows above
     * its decision, the Checks' line among them; empty once it is no longer to be worked.
     */
    checklist: ChecklistLine[];
    /** The engine's line above them: "Ready to decide.", or how many to look at; absent with none. */
    checklistSummary?: string;
    /**
     * Why the satisfying Outcome would be refused now, its Evidence incomplete, never offered as if
     * it would record (DocuSign's Finish guides to what is required). `here` when this page takes
     * the file, so the button stays and one press adds the file chosen and decides; the sentence
     * then says so, else it is the engine's sentences of what is missing and the button is disabled.
     */
    blocked?: Blocked;
    /** What each Check that found a concern found, which the concern line says (wave 7, outside O23). */
    concerns?: string[];
  };
  /**
   * The Evidence a decision cites, as `get-case` gives it (`decision_evidence_ids`), in that order:
   * every current item, those bound toward no Requirement first, then by Requirement.
   */
  evidence: {
    id: string;
    /** The Document's or the Form's name. */
    label: string;
    kind: EvidenceKind;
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
    /** "Add what is still needed: a quote and a justification.", when a type is missing. */
    stillNeeded?: string;
  };
  /**
   * The case's discussion: its latest 20 threads, oldest first, each reply under its comment, and
   * the sentence saying how many comments they left out, if any. `names` names everyone the
   * comments mention, "Someone" for an Actor no longer found.
   */
  comments: LandingComment[];
  earlierText?: string;
  names: (actorId: string) => string;
  /** Whether this person may comment here: with `project.write`, under the link's own rule. */
  mayComment: boolean;
  /** Why this person cannot decide now, in the engine's words; absent when they can. */
  cannotDecide?: string;
  /**
   * A submission's Checks as their runs stand (A): the summary, and each run with how it would hold
   * the submit, if it would; null for another kind, or when none has run.
   */
  checks: { summary: string; items: { run: CheckRunView; held: HeldCheck | null }[] } | null;
  /**
   * What a Return may ask the requester to fix, named by hand (A; docs/assisted-submission.md,
   * Return asks): the candidates of the Requirements the Outcomes that return reopen, each once,
   * with its sentence and the Outcomes it belongs to; null without `returnAsks` or a candidate.
   */
  asks: { candidates: (Pick<Candidate, "about" | "text"> & { outcomes: string[] })[] } | null;
  /**
   * "I can't do this" (DECISIONS.md, from an emailed page a person may say "I can't do this"): who
   * is told, by name, whoever manages the case for this person; and where this person signs in to
   * reassign it, when they may, the case page with its reassignment open. Null when no one is left
   * to tell and they may not reassign.
   */
  cantDo: {
    told: string[];
    reassign?: string;
    /**
     * The others it asks, when there are any, who may decide it once this person steps aside (wave 7,
     * outside O25); then the page offers Step aside rather than telling whoever may reassign.
     */
    aside?: { others: string[]; kind: RequirementEvaluation["kind"] };
  } | null;
  /**
   * A task an operation completes (wave 7): what is held, and where the reader signs in to do it,
   * the task on the case page; the emailed page itself never sets a code (docs/security.md).
   */
  task?: { sentence: string; action: string; href: string };
  signIn: {
    required: boolean;
    satisfied: boolean;
    /** The name of whoever is signed in on this browser when it is someone else. */
    wrongActorName?: string;
    href: string;
    /** "This decision needs you to sign in first." */
    sentence: string;
  };
}

/** The satisfying Outcome's obstacle on an emailed page (`LandingView.requirement.blocked`). */
export interface Blocked {
  sentence: string;
  here: boolean;
}

/**
 * Why the satisfying Outcome cannot record yet, the evaluation's missing Evidence: the line that
 * says to add it above when the page takes it, else what is missing. None with nothing missing or
 * no satisfying Outcome offered.
 */
export function blockedBy(
  outcomes: RequirementEvaluation["outcomes"],
  missing: string[],
  upload: { allowed: boolean; types: string[] },
): Blocked | undefined {
  const satisfying = outcomes.find((o) => isSatisfying(o.effect));
  if (!satisfying || missing.length === 0) return undefined;
  return upload.allowed
    ? { sentence: addThenDecide(upload.types, satisfying.name), here: true }
    : { sentence: missing.join(" "), here: false };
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
 * their replies; `earlierText` says how many comments are left out.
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
  const names = await actorNames(tx, [...new Set(named)]);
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
  const earlier = (total?.n ?? 0) - all.length;
  return {
    comments: threads(all).map((t) => ({ ...item(t.comment), replies: t.replies.map(item) })),
    ...(earlier
      ? {
          earlierText:
            earlier === 1
              ? "1 earlier comment is not shown."
              : `${groupDigits(String(earlier))} earlier comments are not shown.`,
        }
      : {}),
    names: nameOf,
  };
}

/**
 * Whom the page is to and what it is about: the recipient and their Organization, and the Case and
 * Requirement of their Assignment. An emailed link is one; an approval card's copy is another
 * (ADR 0014: the card is the emailed page's content).
 */
export type LandingTarget = Pick<
  ResolvedLink,
  "session" | "actor" | "email" | "organization" | "projectId" | "caseId" | "requirementId"
>;

/** Whom a page is to: its recipient by their own name, and their Organization. */
const addressedTo = (target: LandingTarget, whyYouMayAct?: string | null) => ({
  recipient: {
    actorId: target.actor.id,
    name: target.actor.displayName,
    email: target.email,
    ...(whyYouMayAct ? { whyYouMayAct } : {}),
  },
  organization: { name: target.organization.name, slug: target.organization.slug },
});

/** Whom a link's page is to: the link's life, its recipient by their own name, and their Organization. */
const addressed = (link: ResolvedLink, whyYouMayAct?: string | null) => ({
  link: { id: link.id, life: linkLife(link.expiresAt) },
  ...addressedTo(link, whyYouMayAct),
});

/** The target's own Actor on `channel`, email unless said, reading under the target's session. */
const readAs = <T>(
  deps: ServiceDeps,
  target: Pick<LandingTarget, "session" | "actor">,
  operation: string,
  fn: (ctx: OperationContext) => Promise<T>,
  channel: Channel = "email",
): Promise<T> =>
  runInContext(
    deps,
    { session: target.session, actor: target.actor, channel },
    { auditSubject: { kind: "operation", detail: { operation } } },
    fn,
  );

/** An Evidence item as the emailed page lists it, with the Requirement it is toward. */
function landingEvidence(
  e: Awaited<ReturnType<typeof evidenceItems>>[number],
  requirementNames: ReadonlyMap<string, string>,
  intakeId: string | null,
) {
  const towardName = e.requirement_id ? requirementNames.get(e.requirement_id) : undefined;
  return {
    id: e.id,
    kind: e.kind,
    label:
      e.kind === "document" ? (e.document_name ?? "Document") : (e.form_name ?? "Form response"),
    ...(e.version_text ? { version: e.version_text } : {}),
    ...(e.file_text ? { file: e.file_text } : {}),
    ...(towardName ? { towardName } : {}),
    downloadable: e.kind === "document" && e.document_id !== null,
    inFacts: e.form_response_id !== null && e.form_response_id === intakeId,
  };
}

export async function emailLanding(
  deps: ServiceDeps,
  link: ResolvedLink,
  secret: string,
  signedInAs: string | undefined,
): Promise<LandingView> {
  const page = await landingFor(deps, link, {
    returnTo: `/email/${secret}`,
    signedInAs,
    channel: "email",
    operation: "email-landing",
  });
  return { link: { id: link.id, life: linkLife(link.expiresAt) }, ...page };
}

type Evaluated = ReturnType<typeof withChecks>;
type RequirementShown = Evaluated["requirements"][number];
type Spec = ReturnType<ReturnType<typeof RequirementCatalog.of>["spec"]>;

/**
 * The page's upload: allowed once sign-in is met and the Requirement takes Evidence now, with the
 * types it names still missing; a Condition's count says itself among `missing`.
 */
function uploadOf(
  evaluation: Evaluated,
  requirement: RequirementShown,
  spec: Spec,
  requirementId: string,
  signInSatisfied: boolean,
) {
  const asked = new Set(spec?.requires?.documents?.map((d) => d.type));
  const missingTypes = requirement.evidence.accepts
    .filter((t) => t.missing && asked.has(t.slug))
    .map((t) => t.name);
  const adds = evaluation.actions.some(
    (a) => a.command === "add-evidence" && a.requirementId === requirementId,
  );
  return {
    allowed: signInSatisfied && adds,
    accepts: requirement.evidence.accepts,
    maxBytes: EMAIL_UPLOAD_MAX_BYTES,
    missingTypes,
    ...(missingTypes.length
      ? { stillNeeded: `Add what is still needed: ${joinNames(missingTypes)}.` }
      : {}),
  };
}

/**
 * The Requirement as the page shows it, waiting on others than the reader, by name; the Checks' own
 * checklist line is left out where the page lists their runs, so its count is too.
 */
function requirementView(
  requirement: RequirementShown,
  spec: Spec,
  readerId: string,
  names: Readonly<Record<string, string>>,
  listsChecks: boolean,
  at: { now: Date; zone: string | undefined },
) {
  return {
    id: requirement.id,
    name: requirement.name,
    kind: requirement.kind,
    ...(spec?.description ? { description: spec.description } : {}),
    whyRequired: requirement.whyRequired,
    explanation: without(requirement.explanation, requirement.evidence.missing),
    status: requirement.status,
    ...dueOf(requirement, at.now, at.zone, true),
    overdue: requirement.overdue,
    waitingOn: requirement.waitingOn
      .filter((id) => id !== readerId)
      .map((id) => names[id] ?? "Someone"),
    missing: requirement.evidence.missing,
    ...shownChecklist(requirement.checklist, listsChecks),
  };
}

/**
 * Who "I can't do this" tells, and the sign-in that leads to reassigning when the evaluation offers
 * this person `reassign`: through the Organization's sign-in with their address, back to the case
 * page with the reassignment open, so a forwarded link reaches it only by their own sign-in.
 */
async function cantDoView(
  ctx: OperationContext,
  link: LandingTarget,
  actions: Evaluated["actions"],
  requirement: RequirementShown,
  names: Record<string, string>,
  spec: Spec,
): Promise<LandingView["cantDo"]> {
  const others = asideFor(requirement, spec, link.actor.id);
  const aside = others
    ? { others: others.map((id) => names[id] ?? "Someone"), kind: requirement.kind }
    : undefined;
  const told = (await cantRecipients(ctx, link)).map((t) => t.name);
  const reassigns = actions.some(
    (a) => a.command === "reassign" && a.requirementId === link.requirementId,
  );
  const project = reassigns
    ? await one<{ slug: string }>(
        ctx.tx,
        sql`SELECT slug FROM projects WHERE id = ${link.projectId}`,
      )
    : undefined;
  const page = project
    ? `/projects/${project.slug}/cases/${link.caseId}?${new URLSearchParams({ requirement: link.requirementId, act: "reassign" })}`
    : undefined;
  const reassign = page
    ? `/auth/sign-in?${new URLSearchParams({ organization: link.organization.slug, return_to: page, login_hint: link.email })}`
    : undefined;
  if (!told.length && !reassign && !aside) return null;
  return { told, ...(reassign ? { reassign } : {}), ...(aside ? { aside } : {}) };
}

/**
 * Who the page offers to leave it with when the reader steps aside (wave 7, review B1), as the
 * engine's `asideOthers` decides: the others it waits on who have not decided it, when they are
 * enough for its rule; none under "all", where everyone asked must decide. The command checks it
 * again, so a page read before the pool changed is refused, not obeyed.
 */
function asideFor(
  requirement: RequirementShown,
  spec: Spec,
  readerId: string,
): string[] | undefined {
  const rule = spec?.satisfiedBy;
  if (!rule || "all" in rule || !requirement.waitingOn.includes(readerId)) return undefined;
  const decided = new Set(requirement.satisfiedBy.map((d) => d.deciderId));
  const others = requirement.waitingOn.filter((id) => id !== readerId && !decided.has(id));
  const needed =
    ("atLeast" in rule ? rule.atLeast : 1) - [...decided].filter((id) => id !== readerId).length;
  return others.length > 0 && others.length >= needed ? others : undefined;
}

/** The sign-in the decision may need: met by its own person, and naming another who is signed in. */
/** Why the reader cannot decide, or, on a task an operation completes, where it is done (wave 7). */
async function whyNotOrTask(
  tx: Tx,
  link: LandingTarget,
  requirement: RequirementEvaluation,
  cannotDecide: string | undefined,
): Promise<Pick<LandingView, "cannotDecide" | "task">> {
  const code = requirement.completedBy?.setAccessCode;
  if (code) return { task: await taskView(tx, link, await participantName(tx, code)) };
  return cannotDecide ? { cannotDecide } : {};
}

/** A task's page: the held email, and Set the code through sign-in, on the task's own row. */
async function taskView(tx: Tx, link: LandingTarget, person: string) {
  const project = await one<{ slug: string }>(
    tx,
    sql`SELECT slug FROM projects WHERE id = ${link.projectId}`,
  );
  const page = `/projects/${project?.slug}/cases/${link.caseId}?${new URLSearchParams({ requirement: link.requirementId })}`;
  const params = { organization: link.organization.slug, return_to: page, login_hint: link.email };
  return {
    sentence: accessCode.held(person),
    action: accessCode.action,
    href: `/auth/sign-in?${new URLSearchParams(params)}`,
  };
}

function signInView(
  link: LandingTarget,
  returnTo: string,
  at: {
    required: boolean;
    signedInAs: string | undefined;
    names: Readonly<Record<string, string>>;
  },
) {
  const { required, signedInAs, names } = at;
  const params = new URLSearchParams({
    organization: link.organization.slug,
    return_to: returnTo,
    login_hint: link.email,
  });
  const wrong = signedInAs && signedInAs !== link.actor.id ? names[signedInAs] : undefined;
  return {
    required,
    satisfied: !required || signedInAs === link.actor.id,
    ...(wrong ? { wrongActorName: wrong } : {}),
    href: `/auth/sign-in?${params.toString()}`,
    sentence: "This decision needs you to sign in first.",
  };
}

/**
 * The emailed page's view for any target (ADR 0014): an emailed link's, or an approval card's,
 * read on that surface's channel. `signedInAs` is who the surface shows signed in, for a
 * Requirement that needs sign-in; `returnTo` is where its sign-in lands.
 */
export async function landingFor(
  deps: ServiceDeps,
  link: LandingTarget,
  options: {
    returnTo: string;
    signedInAs: string | undefined;
    channel: Channel;
    operation: string;
  },
): Promise<Omit<LandingView, "link">> {
  const { signedInAs } = options;
  const read = async (ctx: OperationContext) => {
    const { tx, now } = ctx;
    const actor = actorFor(ctx, link.projectId);
    const loaded = await loadCase(ctx, { caseId: link.caseId, projectId: link.projectId });
    // The conditions of the decision carry the Checks' line, as the web app's do (`get-case`).
    const checks = await caseChecks(ctx, loaded, null);
    const shown = await evidenceItems(
      ctx,
      { caseId: link.caseId, state: loaded.state, asOf: null },
      checks,
    );
    const evaluation = withChecks(evaluate(loaded.state, now, actor, link.actor.id), shown, checks);
    const requirement = evaluation.requirements.find((r) => r.id === link.requirementId);
    if (!requirement) throw new Error("The link's requirement is not on its case.");
    const names = loaded.state.names.actors;
    const spec = RequirementCatalog.of(loaded.definition, loaded.state.changes).spec(
      link.requirementId,
    );

    const heading = await readCaseHeading(tx, loaded.row.id);
    const requirementNames = new Map(evaluation.requirements.map((r) => [r.id, r.name]));
    const items = new Map(shown.map((e) => [e.id, e]));
    const evidence = decisionEvidenceIds(loaded.state).flatMap((id) => items.get(id) ?? []);

    const decide = evaluation.actions.find(
      (a) => a.command === "decide" && a.requirementId === link.requirementId,
    );
    const outcomes = decide ? requirement.outcomes : [];
    const cannotDecide = decide ? undefined : whyNot(loaded.state, requirement, actor, now);

    const required = requiresSignIn(deps.defaults, spec);
    const signInSatisfied = !required || signedInAs === link.actor.id;

    const { missingTypes, ...upload } = uploadOf(
      evaluation,
      requirement,
      spec,
      link.requirementId,
      signInSatisfied,
    );
    const runs = await submissionChecks(ctx, link, requirement.kind);
    const blocked = blockedBy(outcomes, requirement.evidence.missing, {
      allowed: upload.allowed,
      types: missingTypes,
    });
    return {
      ...addressedTo(link, requirement.whyYouMayAct),
      case: {
        id: loaded.row.id,
        ...heading,
        ...splitFacts(await caseFacts(tx, loaded), loaded),
        ...(evaluation.ended && evaluation.blockers[0] ? { ended: evaluation.blockers[0] } : {}),
      },
      requirement: {
        ...requirementView(requirement, spec, link.actor.id, names, runs !== null, {
          now,
          zone: loaded.state.calendar?.timeZone,
        }),
        ...(blocked ? { blocked } : {}),
        ...concernsOf(checks, shown),
      },
      evidence: evidence.map((e) =>
        landingEvidence(e, requirementNames, loaded.row.intake_form_response_id),
      ),
      outcomes,
      reasonHelp: requirement.reasonHelp,
      upload,
      ...(await latestThreads(tx, link.caseId, now)),
      mayComment: ctx.permissions.project(link.projectId).has("project.write"),
      checks: runs,
      asks: await namedAsks(ctx, loaded, link.requirementId, outcomes),
      ...(await whyNotOrTask(tx, link, requirement, cannotDecide)),
      cantDo: await cantDoView(ctx, link, evaluation.actions, requirement, names, spec),
      signIn: signInView(link, options.returnTo, { required, signedInAs, names }),
    };
  };
  return readAs(deps, link, options.operation, read, options.channel);
}

/**
 * What an External Participant's page shows (2; docs/api-surface.md, Emailed pages), and nothing
 * else: the Organization; the ask as the page's heading; the Case by its Process and number; the
 * Requirement's hint and deadline; a Return's reason and its free-text asks; the document types it
 * asks for, each with whether one is still missing and the current files of it, a Member's credited
 * to the Organization; their Decisions on it; the upload form and the decision; who added them. No
 * fact, comment, other Requirement, other Evidence, or Member's name but the inviter's and the
 * returner's.
 */
export interface ParticipantView {
  link: { id: string; life: string };
  /** The recipient by their own name, without their Party. */
  recipient: { actorId: string; name: string; email: string };
  organization: { name: string; slug: string };
  case: { id: string; title: string | null; processName: string; number: number };
  /** "Subaward monitoring, Case 4" */
  caseLine: string;
  /** "Kettle Basin Community Action Agency asks Ferncliff Housing Alliance for Quarter 2 reports." */
  ask: string;
  /** A Condition's text, which its decider wrote, quoted under the heading (wave 7, ET-10). */
  condition?: string;
  requirement: {
    id: string;
    name: string;
    kind: string;
    /** The author's hint; none for a Condition, whose hint was written to its decider. */
    hint?: string;
    due?: string;
    overdue: boolean;
    status: string;
    /** The engine's sentences for what is still missing. */
    missing: string[];
  };
  /** The Return in force: who returned it, why, and the asks a participant can answer. */
  returned: ParticipantReturn | null;
  /** The document types asked for, in the order asked, each ticked once a current file of it is here. */
  needed: { slug: string; name: string; missing: boolean }[];
  /** Their own by their Document's name; a Member's by its file's, with `added` naming the Organization. */
  evidence: {
    id: string;
    label: string;
    typeSlug: string | null;
    /** "12 September 2026" */
    when: string;
    added?: string;
    version?: string;
    file?: string;
    downloadable: boolean;
    /**
     * Their own file as the page after their Submit names it (wave 7, outside O13): the file name of
     * the version sent, and the version it replaced: "q2-financial-v2.pdf, version 2, replaces
     * version 1".
     */
    sent?: string;
    /** For a file of a type a Return asks for again, the day it was sent back (wave 7, ET-10). */
    sentBack?: string;
  }[];
  /** The line above the satisfying Outcome once every type asked for is here. */
  ready?: string;
  /** Why the satisfying Outcome cannot record yet, as on a Member's page (`LandingView`). */
  blocked?: Blocked;
  /** What happens once they have acted, under "Sent", or "Acknowledged" for an acknowledgement. */
  next: string;
  done: "Sent" | "Acknowledged";
  /** "Avery Admin at Kettle Basin Community Action Agency added you for Ferncliff Housing Alliance." */
  addedYou: string;
  outcomes: RequirementEvaluation["outcomes"];
  /** The help of their optional note, the decision's reason. */
  noteHelp: string;
  /** `chosen`: the type a Return asks for again, which the form picks. */
  upload: LandingView["upload"] & { chosen?: string };
}

/** Refuses a participant's page whose Requirement asks for an access code this proof does not open (wave 7). */
async function refuseWithoutCode(
  tx: Tx,
  link: ResolvedLink,
  spec: Spec,
  proof: string | undefined,
): Promise<void> {
  if (!requiresAccessCode(spec)) return;
  if (await proofHolds(tx, { caseId: link.caseId, actorId: link.actor.id }, proof)) return;
  throw new ServiceError("not_permitted", linkRejectionMessages.access_code_required, {
    link_rejection: "access_code_required",
  });
}

export async function participantView(
  deps: ServiceDeps,
  link: ResolvedLink,
  /** The proof of the access code this browser entered, which a Requirement asking for one needs (wave 7). */
  proof?: string,
): Promise<ParticipantView> {
  return readAs(deps, link, "email-participant", async (ctx) => {
    const { tx, now } = ctx;
    const loaded = await loadCase(ctx, { caseId: link.caseId, projectId: link.projectId });
    const spec = RequirementCatalog.of(loaded.definition, loaded.state.changes).spec(
      link.requirementId,
    );
    // No page of what is asked without the code's proof, whatever path asks for it.
    await refuseWithoutCode(tx, link, spec, proof);
    const evaluation = evaluate(loaded.state, now, actorFor(ctx, link.projectId), link.actor.id);
    const requirement = evaluation.requirements.find((r) => r.id === link.requirementId);
    if (!requirement) throw new Error("The link's requirement is not on its case.");
    const may = (command: string) =>
      evaluation.actions.some(
        (a) => a.command === command && a.requirementId === link.requirementId,
      );
    const organization = link.organization.name;
    const party = (await participantParties(tx, [link.actor.id])).get(link.actor.id);
    const heading = await participantHeading(tx, loaded.row.id, link.actor.id);
    const outcomes = may("decide") ? requirement.outcomes : [];
    const returned = await returnedTo(
      tx,
      loaded,
      { requirementId: link.requirementId, actorId: link.actor.id },
      requirement.status,
    );
    const evidence = sentBackMarked(
      await towardEvidence(tx, loaded, link),
      requirement,
      returned,
      loaded.state.calendar?.timeZone,
    );
    const act = requirement.kind === "acknowledgement" ? "acknowledge" : "send";
    return {
      ...addressed(link),
      link: { id: link.id, life: linkLife(link.expiresAt, act) },
      case: { id: loaded.row.id, ...heading },
      caseLine: caseLine(heading.processName, heading.number),
      ...askedOf(requirement, spec, outcomes, {
        organization,
        party: party && !party.person ? party.name : null,
        canAdd: may("add-evidence"),
        now,
        zone: loaded.state.calendar?.timeZone,
      }),
      returned,
      evidence,
      next: participantPage.next(organization, requirement.kind === "acknowledgement"),
      done: requirement.kind === "acknowledgement" ? "Acknowledged" : "Sent",
      addedYou: participantPage.addedYou(
        (await inviterOf(tx, link.actor.id))?.display_name ?? null,
        organization,
        party?.name ?? null,
      ),
      outcomes,
      noteHelp: participantPage.noteHelp(organization),
      upload: await participantUpload(tx, requirement, spec, may("add-evidence")),
    };
  });
}

/**
 * A file of a type a Return asks for again, marked with the day it was sent back, so it never
 * reads as counting (wave 7, ET-10).
 */
function sentBackMarked(
  evidence: ParticipantView["evidence"],
  requirement: RequirementEvaluation,
  returned: ParticipantReturn | null,
  zone: string | undefined,
): ParticipantView["evidence"] {
  if (!returned) return evidence;
  const again = new Set(requirement.evidence.accepts.filter((t) => t.returned).map((t) => t.slug));
  return evidence.map((e) =>
    e.typeSlug && again.has(e.typeSlug) ? { ...e, sentBack: formatDate(returned.at, zone) } : e,
  );
}

/**
 * The participant's upload: the types asked for and those an outside party sends (wave 7, ET-10),
 * without the Document a file would become a Version of, which a Member may have named; a type a
 * Return asks for again first, and chosen, the engine counting it missing until a new file answers it.
 */
async function participantUpload(
  tx: Tx,
  requirement: RequirementEvaluation,
  spec: Spec,
  allowed: boolean,
): Promise<ParticipantView["upload"]> {
  const outside = await outsideTypes(tx);
  const order = (spec?.requires?.documents ?? []).map((d) => d.type);
  const chosen = requirement.evidence.accepts.find((t) => t.returned)?.slug;
  return {
    allowed,
    accepts: requirement.evidence.accepts
      .filter((t) => order.includes(t.slug) || outside.has(t.slug))
      .map((t) => ({ ...t, replaces: null }))
      .sort((a, b) => Number(b.returned) - Number(a.returned)),
    ...(chosen ? { chosen } : {}),
    maxBytes: EMAIL_UPLOAD_MAX_BYTES,
  };
}

/** The document types an outside party may send (wave 7, ET-10), by slug. */
async function outsideTypes(tx: Tx): Promise<Set<string>> {
  const found = await rows<{ slug: string }>(
    tx,
    sql`SELECT slug FROM document_types WHERE outside AND archived_at IS NULL`,
  );
  return new Set(found.map((t) => t.slug));
}

/**
 * What the participant's page says is asked: the ask, by what is asked; the Requirement, a
 * Condition's without its hint, written to its decider; the types asked for in the order asked, so
 * one ticked keeps its place, a type a Return asks for again still missing; and, once none is
 * missing, the line above the satisfying Outcome; while Evidence is missing, what stands in its way.
 */
function askedOf(
  requirement: RequirementEvaluation,
  spec: Requirement | undefined,
  outcomes: RequirementEvaluation["outcomes"],
  to: {
    organization: string;
    party: string | null;
    canAdd: boolean;
    now: Date;
    zone: string | undefined;
  },
): Pick<ParticipantView, "ask" | "condition" | "requirement" | "needed" | "ready" | "blocked"> {
  const { organization, party } = to;
  const condition = requirement.origin === "condition";
  const kind = requirement.kind === "acknowledgement" ? "acknowledgement" : "submission";
  const order = (spec?.requires?.documents ?? []).map((d) => d.type);
  const needed = requirement.evidence.accepts
    .filter(({ slug }) => order.includes(slug))
    .map(({ slug, name, missing }) => ({ slug, name, missing }))
    .sort((a, b) => order.indexOf(a.slug) - order.indexOf(b.slug));
  const satisfying = outcomes.find((o) => o.effect === "satisfies");
  const blocked = blockedBy(outcomes, requirement.evidence.missing, {
    allowed: to.canAdd && requirement.evidence.accepts.length > 0,
    types: needed.filter((t) => t.missing).map((t) => t.name),
  });
  return {
    ask: participantPage.ask({
      organization,
      party,
      requirement: requirement.name,
      asked: condition ? "condition" : kind,
    }),
    ...(condition ? { condition: requirement.name } : {}),
    requirement: {
      id: requirement.id,
      name: requirement.name,
      kind: requirement.kind,
      ...(spec?.description && !condition ? { hint: spec.description } : {}),
      ...dueOf(requirement, to.now, to.zone, true),
      overdue: requirement.overdue,
      status: requirement.status,
      missing: requirement.evidence.missing,
    },
    needed,
    ...(needed.length && needed.every((t) => !t.missing) && satisfying
      ? { ready: participantPage.ready(organization, satisfying.name) }
      : {}),
    ...(blocked ? { blocked } : {}),
  };
}

/**
 * The current Evidence toward the link's Requirement, which the participant's Decision cites: their
 * own by its Document's name, a Member's by its file's name and the Organization, never the Member
 * (2), each with its type and the day it was added. Read past the participant's own grants, which
 * hold no read.
 */
async function towardEvidence(
  tx: Tx,
  loaded: LoadedCase,
  link: ResolvedLink,
): Promise<ParticipantView["evidence"]> {
  const read = { tx, permissions: systemPermissions() };
  const items = await evidenceItems(read, { caseId: link.caseId, state: loaded.state, asOf: null });
  const byId = new Map(items.map((e) => [e.id, e]));
  const toward = { actor: link.actor, requirementId: link.requirementId };
  return decisionEvidenceIds(loaded.state, toward).flatMap((id) => {
    const e = byId.get(id);
    if (!e) return [];
    const own = loaded.state.evidence.some((x) => x.id === id && x.addedBy === link.actor.id);
    return {
      id,
      label: (own ? e.document_name : e.original_name) ?? "File",
      typeSlug: e.document_type_slug,
      when: formatDate(new Date(e.created_at)),
      ...(own ? {} : { added: addedByOrganization(link.organization.name) }),
      ...(e.version_text ? { version: e.version_text } : {}),
      ...(e.file_text ? { file: e.file_text } : {}),
      downloadable: own && e.document_id !== null,
      ...(own && e.original_name ? { sent: sentName(e.original_name, e.version_text) } : {}),
    };
  });
}

/** The Checks of the link's Requirement when it is a submission, read only. */
async function submissionChecks(
  ctx: OperationContext,
  link: LandingTarget,
  kind: string,
): Promise<LandingView["checks"]> {
  const scope = {
    project_id: link.projectId,
    case_id: link.caseId,
    requirement_id: link.requirementId,
  };
  const found = kind === "submission" ? await standing(ctx, scope, { blind: true }) : null;
  const items = unique(found ?? []).flatMap((s) =>
    s.run ? [{ run: s.run, held: mayHold(s) && raised(s.run) ? heldCheck(s.run) : null }] : [],
  );
  return items.length
    ? {
        summary: requesterSummary(items.filter((i) => i.run.result).map((i) => storedRun(i.run))),
        items,
      }
    : null;
}

/** The facts as a page shows them: the key few, then the rest (`keyFactsOf`). */
function splitFacts(facts: { slug: string; label: string; value: string }[], loaded: LoadedCase) {
  const { key, rest } = keyFactsOf(facts, loaded.definition.keyFacts);
  const shown = ({ label, value }: { label: string; value: string }) => ({ label, value });
  return { facts: key.map(shown), moreFacts: rest.map(shown) };
}

/** A decision tried for the page alone, which records nothing. */
const TRIED = "00000000-0000-7000-8000-000000000000";

/** What a Return from the page may ask for: the candidates of the Requirements each returning Outcome reopens. */
async function namedAsks(
  ctx: OperationContext,
  loaded: LoadedCase,
  requirementId: string,
  outcomes: RequirementEvaluation["outcomes"],
): Promise<LandingView["asks"]> {
  if (!loaded.definition.returnAsks) return null;
  const found = new Map<string, NonNullable<LandingView["asks"]>["candidates"][number]>();
  for (const { name } of outcomes.filter((o) => o.effect === "returns")) {
    const tried = { requirementId, decisionId: TRIED, outcome: name, rationale: "-" };
    const reopened = reopenedBy(ctx, loaded, { command: "decide", ...tried });
    const list = await candidates(ctx.tx, loaded, Array.isArray(reopened) ? reopened : []);
    for (const { key, about, text } of list) {
      found.set(key, { about, text, outcomes: [...(found.get(key)?.outcomes ?? []), name] });
    }
  }
  return found.size ? { candidates: [...found.values()] } : null;
}

/**
 * What each Check found where the page's conditions show it found a concern: each result on a
 * current item and on a Requirement, as `withChecks` counts them (wave 7, outside O23; service
 * C-5), so the page's concern line says what to look at, in the engine's reviewer sentences: the
 * concern, then what it found. A hidden result is left out.
 */
export function concernsOf(
  checks: Pick<CaseChecks, "runs" | "requirements">,
  evidence: { superseded_by_evidence_id: string | null; checks: EvidenceCheck[] }[],
): { concerns?: string[] } {
  const shown = new Set(
    [
      ...evidence.filter((item) => item.superseded_by_evidence_id === null),
      ...Object.values(checks.requirements).map((own) => ({ checks: own })),
    ].flatMap((item) => item.checks.map((run) => run.check_run_id)),
  );
  const concerns = checks.runs
    .filter((run) => shown.has(run.id) && !run.hidden && run.result === "concern")
    .map((run) => reviewerSentences(storedRun(run)).join(" "));
  return concerns.length ? { concerns } : {};
}

/**
 * The checklist as the page shows it, with the line above it counting only those lines: where the
 * page lists the Checks' runs itself, their line is left out, and so is its count.
 */
export function shownChecklist(checklist: ChecklistLine[], listsChecks: boolean) {
  return withSummary(listsChecks ? checklist.filter((l) => l.kind !== "checks") : checklist);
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
    requirement.outcomes.find((o) => !isSatisfying(o.effect)) ?? requirement.outcomes[0];
  const tried = preview(
    state,
    {
      command: "decide",
      requirementId: requirement.id,
      decisionId: TRIED,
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

/** The reason, unless the sentences of what happens next already carry it. */
function reasonBeside(next: UsedLinkView["next"], rationale: string | null): string | undefined {
  const oneLine = (text: string) => text.replace(/\s+/g, " ");
  const said = oneLine([next.ended, ...next.open.map((r) => r.explanation)].join(" "));
  return rationale && !said.includes(oneLine(rationale)) ? rationale : undefined;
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
    const target = await one<{ case_id: string; case_requirement_id: string; used_at: Date }>(
      tx,
      sql`SELECT a.case_id, a.case_requirement_id, l.used_at FROM magic_links l
              JOIN assignments a ON a.id = l.assignment_id
             WHERE l.id = ${used.linkId} AND l.used_at IS NOT NULL`,
    );
    if (!target) return undefined;
    const loaded = await loadCase(ctx, { caseId: target.case_id });
    // The Decision recorded when the link was used: its entry's instant is never earlier.
    const decided = await one<{
      actor_id: string;
      on_behalf_of_actor_id: string | null;
      outcome: string;
      rationale: string | null;
      occurred_at: Date;
    }>(
      tx,
      sql`SELECT actor_id, on_behalf_of_actor_id, outcome, rationale, occurred_at FROM decisions
             WHERE case_requirement_id = ${target.case_requirement_id} AND actor_id = ${actorId}
               AND occurred_at >= ${target.used_at}
             ORDER BY occurred_at, id LIMIT 1`,
    );
    const next = nextOf(evaluate(loaded.state, now, actorFor(ctx, loaded.row.project_id), actorId));
    const reason = reasonBeside(next, decided?.rationale ?? null);
    return {
      recipient: member.display_name,
      case: await readCaseHeading(tx, target.case_id),
      next,
      ...(reason ? { reason } : {}),
      ...splitFacts(await caseFacts(tx, loaded), loaded),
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
    // The Decision recorded when the link was used: its entry's instant is never earlier.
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
            LEFT JOIN LATERAL (SELECT id, occurred_at, evidence_ids FROM decisions
                WHERE case_requirement_id = a.case_requirement_id AND actor_id = l.actor_id AND occurred_at >= l.used_at
                ORDER BY occurred_at, id LIMIT 1) d ON true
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

/** A fresh signed download address for one Document Evidence item on the link's Case, or null. */
export async function emailEvidenceUrl(
  deps: ServiceDeps,
  link: ResolvedLink,
  evidenceId: string,
): Promise<string | null> {
  if (!isUuid(evidenceId)) return null;
  // A participant downloads only what they added toward the link's Requirement (2).
  const own =
    link.actor.kind === "external_participant"
      ? sql`AND h.actor_id = ${link.actor.id} AND cr.requirement_id = ${link.requirementId}`
      : sql``;
  return readAs(deps, link, "email-evidence-url", async (ctx) => {
    const bound = await one<{ file_id: string; original_name: string }>(
      ctx.tx,
      sql`SELECT dv.file_id, dv.original_name
            FROM evidence e
            JOIN document_versions dv ON dv.id = e.document_version_id
            JOIN case_history h ON h.id = e.history_id
            LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
           WHERE e.id = ${evidenceId} AND e.case_id = ${link.caseId} AND e.kind = 'document' ${own}`,
    );
    if (!bound) return null;
    await openEvidence(ctx.tx, linkOpener(link, ctx.now), evidenceId);
    return (await signedFile(ctx, bound.file_id, bound.original_name))?.url ?? null;
  });
}

/**
 * A file sent, as the page after names it (wave 7, outside O13): the file name of the version sent,
 * then which version it is: "q2-financial-v2.pdf, version 2, replaces version 1".
 */
const sentName = (file: string, version: string | null) =>
  version ? `${file}, ${version.charAt(0).toLowerCase()}${version.slice(1)}` : file;

/** Who opened a link's page: its own recipient, on channel `email`, at `now`. */
const linkOpener = (link: ResolvedLink, now: Date): Opener => ({
  organizationId: link.organization.id,
  projectId: link.projectId,
  caseId: link.caseId,
  actorId: link.actor.id,
  channel: "email",
  at: now,
});

/**
 * The first open of the link's Assignment by its recipient (docs/audit-package.md, Certificate),
 * recorded when the page shows them what is asked, not its sign-in wall. A mail scanner that fetches
 * the link is recorded too; docs/security.md says what an open proves.
 */
export async function emailOpened(deps: ServiceDeps, link: ResolvedLink): Promise<void> {
  await readAs(deps, link, "email-opened", (ctx) =>
    openAssignments(ctx.tx, linkOpener(link, ctx.now), link.assignmentId),
  );
}
