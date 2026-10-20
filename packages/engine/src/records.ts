import { HOLD_RELEASE_DELAY_DAYS } from "@ofrecord/schemas";
import { DAY_MS } from "./dates.ts";

/**
 * Retention and legal holds, the pure rules (ADR 0018, section 8). Whether a hold covers some
 * material is the database's one check (`hold_ids_covering`), which every deletion path calls;
 * these say only when material falls due and where a hold stands.
 */

const after = (from: Date, days: number) => new Date(from.getTime() + days * DAY_MS);

/**
 * When an unadded transcript may go: once the minutes are sent, or `days` after the meeting with
 * none (GRS 5.2, item 020, intermediary records).
 */
export function transcriptDisposalAt(input: {
  minutesSentAt: Date | null;
  meetingAt: Date;
  days: number;
}): Date {
  return input.minutesSentAt ?? after(input.meetingAt, input.days);
}

/** When notes their writer deleted may go: `days` later; kept notes never. */
export function notesDisposalAt(input: { deletedAt: Date | null; days: number }): Date | null {
  return input.deletedAt ? after(input.deletedAt, input.days) : null;
}

/**
 * Where a hold stands. A released hold still protects what it covered for 30 days, as Microsoft
 * Purview's delay hold does, so a hold released by mistake can be placed again before anything goes.
 */
export function holdStanding(input: { releasedAt: Date | null; now: Date }): {
  state: "in_force" | "released";
  deletionResumesAt: Date | null;
  protects: boolean;
} {
  if (!input.releasedAt) return { state: "in_force", deletionResumesAt: null, protects: true };
  const resumes = after(input.releasedAt, HOLD_RELEASE_DELAY_DAYS);
  return { state: "released", deletionResumesAt: resumes, protects: input.now < resumes };
}

/** An address on a .gov or .mil domain: a sign-up that goes to an assisted install. */
export function isGovernmentAddress(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at < 1) return false;
  return /\.(gov|mil)$/i.test(email.slice(at + 1).trim());
}

/**
 * Whether capture stays off because legal holds are not yet available to a government customer:
 * any deployment shape but dev and SaaS, or an Organization marked as a government body.
 */
export function captureNeedsHolds(input: {
  shape: string;
  governmentEntity: boolean;
  legalHolds: boolean;
}): boolean {
  const government = input.governmentEntity || (input.shape !== "dev" && input.shape !== "saas");
  return government && !input.legalHolds;
}
