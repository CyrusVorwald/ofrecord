import { HOLD_RELEASE_DELAY_DAYS } from "@ofrecord/schemas";
import { plusDays } from "./dates.ts";

/**
 * Retention and legal holds, the pure rules (ADR 0018, section 8). Whether a hold covers some
 * material is the database's one check (`hold_ids_covering`), which every deletion path calls;
 * these say only when material falls due and where a hold stands.
 */

/**
 * When an unadded transcript may go: once the minutes are sent, or `days` after the meeting with
 * none (GRS 5.2, item 020, intermediary records).
 */
export function transcriptDisposalAt(input: {
  minutesSentAt: Date | null;
  meetingAt: Date;
  days: number;
}): Date {
  return input.minutesSentAt ?? plusDays(input.meetingAt, input.days);
}

/**
 * Where a hold stands. A released hold still protects what it covered for 30 days, as Microsoft
 * Purview's delay hold does, so a hold released by mistake can be placed again before anything goes,
 * unless a records officer ended that protection early, as Purview lets an administrator do.
 */
export function holdStanding(input: {
  releasedAt: Date | null;
  protectionEndedAt?: Date | null;
  now: Date;
}): {
  state: "in_force" | "released";
  deletionResumesAt: Date | null;
  protects: boolean;
} {
  if (!input.releasedAt) return { state: "in_force", deletionResumesAt: null, protects: true };
  const resumes = input.protectionEndedAt ?? plusDays(input.releasedAt, HOLD_RELEASE_DELAY_DAYS);
  return { state: "released", deletionResumesAt: resumes, protects: input.now < resumes };
}

/**
 * The two-letter codes of the states, the District, and the territories, under which the .us
 * locality domains name a state or local government (RFC 1480: `state.tx.us`, `co.marin.ca.us`).
 */
const usLocalities = new Set(
  (
    "al ak az ar ca co ct de fl ga hi id il in ia ks ky la me md ma mi mn ms mo mt ne nv nh nj nm " +
    "ny nc nd oh ok or pa ri sc sd tn tx ut vt va wa wv wi wy dc as gu mp pr vi"
  ).split(" "),
);

/**
 * An address of a government: a .gov or .mil domain, the federal `fed.us`, or a state or local
 * government's .us locality domain (owner, 22 October); a sign-up that goes to an assisted
 * install. A plain `example.us`, bought by anyone, is not one.
 */
export function isGovernmentAddress(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at < 1) return false;
  // A fully qualified domain's trailing dot ("agency.gov.") still delivers there.
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (/\.(gov|mil)$/.test(domain)) return true;
  const labels = domain.split(".");
  if (labels.at(-1) !== "us" || labels.length < 3) return false;
  const second = labels.at(-2) as string;
  return second === "fed" || usLocalities.has(second);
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
