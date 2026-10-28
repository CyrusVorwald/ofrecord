import { approvalCard } from "@ofrecord/engine";
import type { ChatCard } from "@ofrecord/ports";
import type { ChatIdentityBasis } from "@ofrecord/schemas";
import type { RegistryDeps } from "../registry/definition.ts";
import { statusCard } from "./card.ts";
import { addressedAsSystem, type CardRow, renderOpen } from "./view.ts";

/** How a settled copy's line reads: an outcome recorded, a refusal or failure, or no longer needed. */
const tones = {
  decided: "good",
  refused: "attention",
  failed: "attention",
  closed: "default",
} as const;

/**
 * A copy as it stands now, drawn from its row: an open copy read again as its person, its buttons
 * carrying the version and Evidence this drawing shows, so a press on it decides on them and a
 * press on an older drawing, on another device, decides on that one's; "Recording your decision…"
 * while its job runs; otherwise the line the row keeps. Undefined once its person or Assignment is
 * gone from sight.
 */
export async function renderCurrent(
  deps: RegistryDeps,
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
  return rendered.card;
}
