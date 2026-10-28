import { uuidv7 } from "@ofrecord/db/ids";
import { approvalCard } from "@ofrecord/engine";
import type {
  ChatCard,
  ChatConversation,
  ChatInbound,
  ChatPlatform,
  ChatUser,
} from "@ofrecord/ports";
import { isRowId } from "@ofrecord/schemas/uuid";
import { sql } from "drizzle-orm";
import { systemActorOf } from "../permissions.ts";
import type { RegistryDeps } from "../registry/definition.ts";
import { one, withSession } from "../session/index.ts";
import { connectCard, DECIDE_VERB } from "./card.ts";
import { identityById, noteHeard, sealConnect } from "./identities.ts";
import { chatDecide } from "./jobs.ts";
import { queueCardSync } from "./queue.ts";
import { renderCurrent } from "./render.ts";
import { choosePreview } from "./unfurl.ts";
import { type CardRow, cardById } from "./view.ts";

/**
 * A verified request from a platform (ADR 0014, section 4, core 3). A press is recorded once by
 * the platform's interaction id, its decision queued as a durable job, and the copy answered with
 * "Recording your decision…" at once, inside the platform's deadline; a retried press finds its
 * row and records nothing twice. A refresh answers the copy as it stands. An install is answered
 * with the card that offers to connect the account.
 */
export async function receiveChat(
  deps: RegistryDeps,
  platform: ChatPlatform,
  inbound: ChatInbound,
): Promise<ChatCard | undefined> {
  return (await receiveThenDraw(deps, platform, inbound))();
}

/**
 * The same, in two steps, for a platform that takes its answer out of band (Slack's response URL):
 * what must happen inside the platform's deadline, recording a press and queuing its decision, is
 * done when this answers; drawing the card, which reads the Case as the person and dry-runs each
 * Outcome, is the step it answers with, run after the platform was answered, as Bolt acknowledges
 * first (`processBeforeResponse` false).
 */
export async function receiveThenDraw(
  deps: RegistryDeps,
  platform: ChatPlatform,
  inbound: ChatInbound,
): Promise<() => Promise<ChatCard | undefined>> {
  // A pasted link and the platform's handshake are answered by their own paths (unfurl.ts, the API).
  if (inbound.kind === "ignored" || inbound.kind === "link" || inbound.kind === "handshake")
    return async () => undefined;
  if (inbound.kind === "installed") {
    await welcome(deps, platform, inbound);
    return async () => undefined;
  }
  // An answer to a question OfRecord asked decides nothing (a pasted link's Show, review B1).
  if (inbound.verb === "choose") return async () => choosePreview(deps, platform, inbound);
  const found = await pressed(deps, platform, inbound);
  return () => drawPressed(deps, platform, inbound, found);
}

/** The address of a Connect button for the account, heard in its conversation. */
async function connectUrl(
  deps: RegistryDeps,
  platform: ChatPlatform,
  user: ChatUser,
  conversation: ChatConversation,
) {
  const sealed = await sealConnect(deps.ports.kms, {
    platform,
    user,
    conversation,
    now: deps.clock.now(),
  });
  return new URL(`/chat/connect/${sealed}`, new URL(deps.publicUrl).origin).toString();
}

/**
 * The first message after the app is added: what it is for and the Connect button. Sent, not
 * answered, since the platform shows nothing an install answers with; a send that fails leaves the
 * person to add the app again.
 */
async function welcome(
  deps: RegistryDeps,
  platform: ChatPlatform,
  inbound: Extract<ChatInbound, { kind: "installed" }>,
): Promise<void> {
  const port = deps.ports.chat?.[platform];
  if (!port) return;
  const url = await connectUrl(deps, platform, inbound.user, inbound.conversation);
  await port.post(
    { user: inbound.user, conversation: inbound.conversation },
    { ...connectCard(platform, url), aside: false },
  );
}

/** A card no copy of OfRecord's stands behind any more. */
const goneCard = (): ChatCard => ({
  summary: "This card no longer works.",
  title: "This card no longer works",
  blocks: [{ kind: "text", text: "Open OfRecord to see what needs you." }],
  actions: [],
});

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * The version and Evidence the pressed drawing showed, from its button (card.ts, `CardShown`), or
 * undefined when the button carries none that parse, which records nothing and draws the copy anew.
 */
function shownOf(
  data: Record<string, unknown>,
): { version: number; evidenceIds: string[] } | undefined {
  const v = text(data.v);
  const e = text(data.e);
  const evidenceIds = e ? e.split(",") : [];
  if (!/^\d{1,15}$/.test(v) || !evidenceIds.every(isRowId)) return undefined;
  return { version: Number(v), evidenceIds };
}

type Pressed =
  | { kind: "gone" }
  | { kind: "stranger" }
  | { kind: "recording"; card: CardRow }
  | { kind: "current"; card: CardRow; basis: "connected" | "entra_same_tenant" };

/**
 * A press or a refresh. The card's data names its Organization and copy, which are only names: the
 * copy is read under that Organization's System session, and acts only when it is a copy on the
 * platform the request came from and the account pressing is the live identity it was sent to.
 */
async function pressed(
  deps: RegistryDeps,
  platform: ChatPlatform,
  inbound: Extract<ChatInbound, { kind: "action" }>,
): Promise<Pressed & { systemId?: string }> {
  const organizationId = text(inbound.data.o);
  const cardId = text(inbound.data.c);
  if (!isRowId(organizationId) || !isRowId(cardId)) return { kind: "gone" };
  const system = await withSession(deps.db, { organizationId }, (tx) =>
    systemActorOf(tx, organizationId),
  );
  if (!system) return { kind: "gone" };
  const session = { organizationId, actorId: system.id };
  const now = deps.clock.now();
  const found = await withSession(deps.db, session, async (tx): Promise<Pressed> => {
    const card = await cardById(tx, cardId, true);
    if (card?.platform !== platform) return { kind: "gone" };
    const identity = await identityById(tx, card.chat_identity_id);
    const owns =
      identity &&
      !identity.revoked_at &&
      identity.platform === platform &&
      identity.tenant_id === inbound.user.tenantId &&
      identity.user_id === inbound.user.userId;
    if (!identity || !owns) return { kind: "stranger" };
    await noteHeard(tx, identity, inbound);
    const outcome = text(inbound.data.outcome);
    const shown = shownOf(inbound.data);
    if (inbound.verb !== DECIDE_VERB || card.state !== "open" || !outcome || !shown)
      return { kind: "current", card, basis: identity.basis };
    const recorded = await one<{ id: string }>(
      tx,
      sql`INSERT INTO chat_interactions (id, organization_id, project_id, case_id, chat_card_id, platform, interaction_id, actor_id, outcome, created_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${organizationId}, ${card.project_id}, ${card.case_id}, ${card.id}, ${platform}, ${inbound.interactionId}, ${card.actor_id}, ${outcome}, ${now}, ${system.id})
          ON CONFLICT ON CONSTRAINT chat_interactions_interaction_unique DO NOTHING RETURNING id`,
    );
    // A retried press: the first one's row stands, and its copy answers as it is now.
    if (!recorded) return { kind: "current", card, basis: identity.basis };
    // The answer below draws this copy, so the revision it shows is rendered.
    await tx.execute(
      sql`UPDATE chat_cards SET state = 'recording', line = NULL, revision = revision + 1, rendered_revision = revision + 1
           WHERE id = ${card.id}`,
    );
    await chatDecide.enqueue(
      tx,
      { organizationId, actorId: system.id, now },
      {
        card_id: card.id,
        interaction_id: inbound.interactionId,
        outcome,
        version: shown.version,
        evidence_ids: shown.evidenceIds,
      },
    );
    return { kind: "recording", card };
  });
  return { ...found, systemId: system.id };
}

/** The card a press is answered with, drawn from what recording it found. */
async function drawPressed(
  deps: RegistryDeps,
  platform: ChatPlatform,
  inbound: Extract<ChatInbound, { kind: "action" }>,
  found: Pressed & { systemId?: string },
): Promise<ChatCard> {
  const systemId = found.systemId ?? "";
  if (found.kind === "gone") return goneCard();
  if (found.kind === "stranger") {
    const url = await connectUrl(deps, platform, inbound.user, inbound.conversation);
    return connectCard(platform, url, approvalCard.notConnected(platform));
  }
  if (found.kind === "recording") {
    const card = await renderCurrent(deps, systemId, { ...found.card, state: "recording" });
    return card ?? statusCardless();
  }
  return (await renderCurrent(deps, systemId, found.card, found.basis)) ?? goneCard();
}

/** "Recording your decision…" when even the Case's heading could not be read. */
const statusCardless = (): ChatCard => ({
  summary: approvalCard.recording,
  title: approvalCard.recording,
  blocks: [],
  actions: [],
});

/**
 * After a reply the platform takes out of band (Slack's response URL) has arrived: if the copy it
 * drew "Recording your decision…" on has moved on meanwhile, its decision settled before the reply
 * landed, so the copy is drawn again and the platform shows the settled state last. A reply never
 * leaves a copy pending.
 */
export async function afterReply(
  deps: RegistryDeps,
  inbound: Extract<ChatInbound, { kind: "action" }>,
): Promise<void> {
  const organizationId = text(inbound.data.o);
  const cardId = text(inbound.data.c);
  if (!isRowId(organizationId) || !isRowId(cardId)) return;
  const system = await withSession(deps.db, { organizationId }, (tx) =>
    systemActorOf(tx, organizationId),
  );
  if (!system) return;
  const now = deps.clock.now();
  await withSession(deps.db, { organizationId, actorId: system.id }, async (tx) => {
    const moved = await one<{ case_id: string }>(
      tx,
      sql`UPDATE chat_cards SET revision = revision + 1 WHERE id = ${cardId} AND state <> 'recording' RETURNING case_id`,
    );
    if (moved) await queueCardSync(tx, { organizationId, actorId: system.id, now }, moved.case_id);
  });
}
