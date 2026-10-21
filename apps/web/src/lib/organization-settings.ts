import { type ChecksCeiling, checksCeilings } from "@ofrecord/schemas/lists";

// The Organization page's settings in sentences (wave 7, SA-8): what is in force, said in one line,
// and whether a change loosens what may act on its own, which asks first (ADR 0003, section 5).

/** What each check setting in force lets checks do, as assisted-submission.md's dial says. */
export const ceilingSentences: Record<ChecksCeiling, string> = {
  off: "Checks are off.",
  advise: "Checks advise the requester and the reviewer.",
  require: "Checks may hold a submission until it is fixed or given a reason.",
  decide: "Checks may also complete a submission or acknowledgement on their own.",
};

const rank = (c: ChecksCeiling) => checksCeilings.indexOf(c);
const lowest = (a: ChecksCeiling, b: ChecksCeiling) => (rank(a) <= rank(b) ? a : b);

interface Ceilings {
  checks_ceiling: ChecksCeiling | null;
  checks_ceiling_default: ChecksCeiling;
  checks_ceiling_profile: ChecksCeiling;
  checks_ceiling_in_force: ChecksCeiling;
}

/** The ceiling in force were `chosen` stored: it, or the default when unset, under the profile's. */
export const ceilingWith = (s: Ceilings, chosen: ChecksCeiling | null): ChecksCeiling =>
  lowest(chosen ?? s.checks_ceiling_default, s.checks_ceiling_profile);

/** Whether storing `chosen` would let checks do more than they do now, which asks first. */
export const loosens = (s: Ceilings, chosen: ChecksCeiling | null): boolean =>
  rank(ceilingWith(s, chosen)) > rank(s.checks_ceiling_in_force);

/**
 * The Checks row's line: what is in force, then where it comes from: "Checks advise the requester
 * and the reviewer. This deployment allows up to decide." or, unset, "... Not set here, so the
 * deployment's default applies."
 */
export function ceilingLine(s: Ceilings): string {
  const from =
    s.checks_ceiling === null ? " Not set here, so the deployment's default applies." : "";
  return `${ceilingSentences[s.checks_ceiling_in_force]}${from} This deployment allows up to ${s.checks_ceiling_profile}.`;
}

interface Assistant {
  assistant_enabled: boolean | null;
  assistant_enabled_default: boolean;
  assistant_available: boolean;
  assistant_in_force: boolean;
}

/** The Assistant row's line: whether it is on and why. */
export function assistantLine(s: Assistant): string {
  if (!s.assistant_available) return "This deployment has no assistant.";
  const on = s.assistant_in_force
    ? "The assistant answers members and drafts reasons when asked."
    : "The assistant is off.";
  return s.assistant_enabled === null
    ? `${on} Not set here, so the deployment's default applies.`
    : on;
}

/** Whether the assistant would be on were `chosen` stored, the default standing for unset. */
export const assistantWith = (s: Assistant, chosen: boolean | null): boolean =>
  s.assistant_available && (chosen ?? s.assistant_enabled_default);
