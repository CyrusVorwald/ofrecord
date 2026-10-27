import {
  accessCode,
  addThenDecide,
  decisionEvidenceIds,
  evaluate,
  formatDateTime,
  groupDigits,
  isSatisfying,
  joinNames,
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
  RequirementEvaluation,
} from "@ofrecord/schemas";
import { mentionIds } from "@ofrecord/schemas/comment-markdown";
import { threads } from "@ofrecord/schemas/comment-text";
import { EMAIL_UPLOAD_MAX_BYTES } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { linkLife, type ResolvedLink } from "../auth/magic-links.ts";
import { participantName } from "../cases/access-codes.ts";
import { actorFor } from "../cases/actor.ts";
import { RequirementCatalog } from "../cases/catalog.ts";
import { evidenceItems } from "../cases/evidence-items.ts";
import { type LoadedCase, loadCase } from "../cases/load-state.ts";
import { type Opener, openAssignments, openEvidence } from "../cases/opens.ts";
import { dueOf } from "../cases/plain-due.ts";
import { requiresSignIn } from "../cases/sign-in.ts";
import { type CaseHeading, caseFacts, keyFactsOf, readCaseHeading } from "../cases/summary.ts";
import { type Candidate, candidates, reopenedBy } from "../checks/asks.ts";
import {
  type CaseChecks,
  caseChecks,
  onCurrentEvidence,
  withChecks,
} from "../checks/case-checks.ts";
import { heldCheck, mayHold, raised, standing, unique } from "../checks/hold.ts";
import { storedRun } from "../checks/views.ts";
import { columnsAsOf, commentsAt, createdBy } from "../comments/reads.ts";
import { signedFile } from "../documents/files.ts";
import { actorNames } from "../members.ts";
import { runInContext } from "../registry/context.ts";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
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
export const addressedTo = (target: LandingTarget, whyYouMayAct?: string | null) => ({
  recipient: {
    actorId: target.actor.id,
    name: target.actor.displayName,
    email: target.email,
    ...(whyYouMayAct ? { whyYouMayAct } : {}),
  },
  organization: { name: target.organization.name, slug: target.organization.slug },
});

/** The target's own Actor on `channel`, email unless said, reading under the target's session. */
export const readAs = <T>(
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
export type Spec = ReturnType<ReturnType<typeof RequirementCatalog.of>["spec"]>;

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
export function splitFacts(
  facts: { slug: string; label: string; value: string }[],
  loaded: LoadedCase,
) {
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
function concernsOf(
  checks: Pick<CaseChecks, "runs" | "requirements">,
  evidence: { superseded_by_evidence_id: string | null; checks: EvidenceCheck[] }[],
): { concerns?: string[] } {
  const shown = new Set(
    [...onCurrentEvidence(evidence), ...Object.values(checks.requirements).flat()].map(
      (run) => run.check_run_id,
    ),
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
