import { approvalCard } from "@ofrecord/engine";
import type { ChatCard } from "@ofrecord/ports";
import type { ChatIdentityBasis } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { withSession } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { statusCard } from "./card.ts";
import { addressedAsSystem, type CardRow, type ChatDeps, renderOpen } from "./view.ts";

/** How a settled copy's line reads: an outcome recorded, a refusal or failure, or no longer needed. */
const tones = {
  decided: "good",
  refused: "attention",
  failed: "attention",
  closed: "default",
} as const;

/**
 * A copy as it stands now, drawn from its row: an open copy read again as its person, which keeps
 * the version and Evidence it now shows so a press decides on them; "Recording your decision…"
 * while its job runs; otherwise the line the row keeps. Undefined once its person or Assignment is
 * gone from sight.
 */
export async function renderCurrent(
  deps: ChatDeps,
  systemId: string,
  card: CardRow,
  basis: ChatIdentityBasis = "connected",
): Promise<ChatCard | undefined> {
  const addressed = await addressedAsSystem(deps, systemId, card);
  if (!addressed) return undefined;
  const data = { organizationId: card.organization_id, cardId: card.id };
  if (card.state === "recording")
    return statusCard(
      addressed.frame,
      { text: approvalCard.recording, tone: "default", recording: true },
      data,
    );
  if (card.state !== "open") {
    return statusCard(addressed.frame, {
      text: card.line ?? approvalCard.noLongerNeeded,
      tone: tones[card.state],
    });
  }
  const rendered = await renderOpen(deps, addressed, {
    basis,
    data,
    ...(card.line ? { note: card.line } : {}),
  });
  await withSession(deps.db, { organizationId: card.organization_id, actorId: systemId }, (tx) =>
    tx.execute(
      sql`UPDATE chat_cards SET shown_version = ${rendered.version}, evidence_ids = ${uuidArray(rendered.evidenceIds)}
             WHERE id = ${card.id} AND state = 'open'`,
    ),
  );
  return rendered.card;
}
