import type { ChatCard } from "@ofrecord/ports";
import type { ChatIdentityBasis, ChatPlatform, Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { loadRequirementSpec } from "../cases/catalog.ts";
import { readCaseHeading } from "../cases/summary.ts";
import { type LandingTarget, landingFor } from "../email/landing.ts";
import { isServiceError } from "../errors.ts";
import type { RegistryExecute } from "../jobs/worker.ts";
import type { ServiceDeps } from "../registry/definition.ts";
import { one, type Tx, withSession } from "../session/index.ts";
import { type CardData, type CardFrame, type CardView, offeredOutcomes, openCard } from "./card.ts";

/** What the chat core runs on: the service's dependencies and its registry. */
export interface ChatDeps extends ServiceDeps {
  execute: RegistryExecute;
}

/** A card's copy as the core reads it. */
export interface CardRow {
  id: string;
  organization_id: string;
  project_id: string;
  case_id: string;
  assignment_id: string;
  actor_id: string;
  chat_identity_id: string;
  platform: ChatPlatform;
  state: "open" | "recording" | "decided" | "refused" | "failed" | "closed";
  line: string | null;
  shown_version: number;
  evidence_ids: string[];
  service_url: string | null;
  conversation_id: string | null;
  message_id: string | null;
  revision: number;
  rendered_revision: number;
  created_at: Date;
}
export const cardColumns = sql`id, organization_id, project_id, case_id, assignment_id, actor_id, chat_identity_id, platform, state, line,
  shown_version::int AS shown_version, evidence_ids::text[] AS evidence_ids, service_url, conversation_id, message_id, revision,
  rendered_revision, created_at`;

export const cardById = (tx: Tx, id: string, lock = false) =>
  one<CardRow>(
    tx,
    sql`SELECT ${cardColumns} FROM chat_cards WHERE id = ${id} ${lock ? sql`FOR UPDATE` : sql``}`,
  );

/** Whom a card is to and what it is about, read as the System, which reads every Case. */
interface Addressed {
  target: LandingTarget;
  platform: ChatPlatform;
  frame: CardFrame;
  version: number;
  /** The Requirement's specification, whose sign-in rule a press meets. */
  spec: Requirement | undefined;
}

/** The person, their Organization, and the Case and Requirement of the card's Assignment. */
export async function addressedCard(
  tx: Tx,
  publicUrl: string,
  card: Pick<
    CardRow,
    "organization_id" | "project_id" | "case_id" | "assignment_id" | "actor_id" | "platform"
  >,
): Promise<Addressed | undefined> {
  const found = await one<{
    display_name: string;
    email: string;
    org_name: string;
    org_slug: string;
    project_slug: string;
    requirement_id: string;
    case_requirement_id: string;
    version: number;
  }>(
    tx,
    sql`SELECT a.display_name, m.email, o.name AS org_name, o.slug AS org_slug, p.slug AS project_slug,
               cr.requirement_id, cr.id AS case_requirement_id, c.version
          FROM actors a JOIN members m ON m.actor_id = a.id AND m.status = 'active'
          JOIN organizations o ON o.id = ${card.organization_id}
          JOIN projects p ON p.id = ${card.project_id}
          JOIN cases c ON c.id = ${card.case_id}
          JOIN assignments x ON x.id = ${card.assignment_id}
          JOIN case_requirements cr ON cr.id = x.case_requirement_id
         WHERE a.id = ${card.actor_id} AND a.disabled_at IS NULL`,
  );
  if (!found) return undefined;
  const target: LandingTarget = {
    session: { organizationId: card.organization_id, actorId: card.actor_id },
    actor: { id: card.actor_id, kind: "member", displayName: found.display_name },
    email: found.email,
    organization: { id: card.organization_id, slug: found.org_slug, name: found.org_name },
    projectId: card.project_id,
    caseId: card.case_id,
    requirementId: found.requirement_id,
  };
  const caseUrl = new URL(
    `/projects/${found.project_slug}/cases/${card.case_id}`,
    new URL(publicUrl).origin,
  );
  caseUrl.searchParams.set("requirement", found.requirement_id);
  // The case page records its first open as from the card (docs/audit-package.md, Certificate).
  caseUrl.searchParams.set("via", card.platform);
  const heading = await readCaseHeading(tx, card.case_id);
  const spec = await loadRequirementSpec(tx, found.case_requirement_id);
  return {
    target,
    platform: card.platform,
    version: Number(found.version),
    spec,
    frame: {
      organization: found.org_name,
      heading,
      requirement: spec?.name ?? found.requirement_id,
      caseUrl: caseUrl.toString(),
    },
  };
}

/** Reads `addressedCard` as the Organization's System Actor. */
export async function addressedAsSystem(
  deps: ServiceDeps,
  systemId: string,
  card: CardRow,
): Promise<Addressed | undefined> {
  return withSession(deps.db, { organizationId: card.organization_id, actorId: systemId }, (tx) =>
    addressedCard(tx, deps.publicUrl, card),
  );
}

/** The emailed page's view, read as the person on the platform's channel. */
const viewFor = (deps: ChatDeps, addressed: Addressed, basis: ChatIdentityBasis) =>
  landingFor(deps, addressed.target, {
    returnTo: new URL(addressed.frame.caseUrl).pathname,
    // A same-tenant Entra account counts as signed in; a connected one as an emailed link does.
    signedInAs: basis === "entra_same_tenant" ? addressed.target.actor.id : undefined,
    channel: addressed.platform,
    operation: "chat-card",
  });

/**
 * The emailed page's view, read as the person on the platform's channel, and the engine's confirmation
 * sentence of each Outcome the card may decide, from a dry run of `decide` as the person at the
 * version the card shows. A dry run the engine refuses leaves that Outcome off the card.
 */
async function cardContent(
  deps: ChatDeps,
  addressed: Addressed,
  basis: ChatIdentityBasis,
): Promise<{ view: CardView; confirmations: Record<string, string> }> {
  const { target } = addressed;
  const view = await viewFor(deps, addressed, basis);
  const caller = { session: target.session, actor: target.actor, channel: addressed.platform };
  const confirmations: Record<string, string> = {};
  for (const outcome of view.outcomes.filter((o) => o.effect === "satisfies")) {
    try {
      const preview = await deps.execute(
        "decide",
        { ...caller, dryRun: true },
        {
          project_id: target.projectId,
          case_id: target.caseId,
          requirement_id: target.requirementId,
          outcome: outcome.name,
          expected_version: addressed.version,
          evidence_ids: view.evidence.map((e) => e.id),
        },
      );
      const said = (preview.body as { confirmation?: string }).confirmation;
      if (said) confirmations[outcome.name] = said;
    } catch (error) {
      if (!isServiceError(error) || error.status >= 500) throw error;
    }
  }
  return { view, confirmations };
}

/**
 * The Outcomes the card would offer the person now, read as the card reads them: a press naming any
 * other, such as one a Teams client edited into `Action.Execute`'s data, decides nothing (static
 * review C-5), as Salesforce re-reads an approval before acting on a press.
 */
export async function offeredNow(
  deps: ChatDeps,
  addressed: Addressed,
  basis: ChatIdentityBasis,
): Promise<string[]> {
  return offeredOutcomes(await viewFor(deps, addressed, basis));
}

/** An open copy, read now: its content, the version and Evidence it shows, and the card, whose buttons carry both. */
export async function renderOpen(
  deps: ChatDeps,
  addressed: Addressed,
  input: { basis: ChatIdentityBasis; data: CardData; note?: string },
): Promise<{ card: ChatCard; version: number; evidenceIds: string[] }> {
  const { view, confirmations } = await cardContent(deps, addressed, input.basis);
  const shown = { version: addressed.version, evidenceIds: view.evidence.map((e) => e.id) };
  return {
    card: openCard(addressed.frame, view, {
      data: input.data,
      shown,
      confirmations,
      ...(input.note ? { note: input.note } : {}),
    }),
    ...shown,
  };
}
