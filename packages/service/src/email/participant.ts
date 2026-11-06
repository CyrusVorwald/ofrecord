import {
  addedByOrganization,
  caseLine,
  decisionEvidenceIds,
  evaluate,
  formatDate,
  participantPage,
} from "@ofrecord/engine";
import type { Requirement, RequirementEvaluation } from "@ofrecord/schemas";
import { EMAIL_UPLOAD_BYTES_MAX } from "@ofrecord/schemas/limits";
import { sql } from "drizzle-orm";
import { linkLife, linkRejectionMessages, type ResolvedLink } from "../auth/magic-links.ts";
import { proofHolds, requiresAccessCode } from "../cases/access-codes.ts";
import { actorFor } from "../cases/actor.ts";
import { RequirementCatalog } from "../cases/catalog.ts";
import { evidenceItems } from "../cases/evidence-items.ts";
import { type LoadedCase, loadCase } from "../cases/load-state.ts";
import { dueOf } from "../cases/plain-due.ts";
import { participantHeading } from "../cases/summary.ts";
import { type ParticipantReturn, returnedTo } from "../checks/asks-standing.ts";
import { ServiceError } from "../errors.ts";
import { inviterOf, participantParties } from "../members.ts";
import { systemPermissions } from "../permissions.ts";
import type { ServiceDeps } from "../registry/definition.ts";
import { rows, type Tx } from "../session/index.ts";

import {
  addressedTo,
  type Blocked,
  blockedBy,
  type LandingView,
  readAs,
  type Spec,
} from "./landing.ts";

/** Whom a link's page is to: the link's life, its recipient by their own name, and their Organization. */
const addressed = (link: ResolvedLink, whyYouMayAct?: string | null) => ({
  link: { id: link.id, life: linkLife(link.expiresAt) },
  ...addressedTo(link, whyYouMayAct),
});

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
    maxBytes: EMAIL_UPLOAD_BYTES_MAX,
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

/**
 * A file sent, as the page after names it (wave 7, outside O13): the file name of the version sent,
 * then which version it is: "q2-financial-v2.pdf, version 2, replaces version 1".
 */
const sentName = (file: string, version: string | null) =>
  version ? `${file}, ${version.charAt(0).toLowerCase()}${version.slice(1)}` : file;
