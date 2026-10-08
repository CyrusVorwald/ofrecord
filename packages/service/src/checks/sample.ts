import type { Check } from "@ofrecord/schemas";
import { sha256Hex } from "../hash.ts";
import type { ServiceDefaults } from "../registry/definition.ts";

/**
 * Sampling (docs/assisted-submission.md, Sampling): a share of the items a `decide` Check would
 * have satisfied goes to a person instead, chosen from the record alone, so the choice can be
 * recomputed and the service draws no random number.
 */

/** Every `decide` Check is proving until its scores are counted (A8), and proving samples half. */
const PROVING_RATE = 0.5;

/** The share a `decide` Check samples: its own, the profile's floor, or the proving rate, the highest. */
export const sampleRate = (check: Check, defaults: Pick<ServiceDefaults, "checks_sample_rate">) =>
  Math.max(check.sample ?? 0, defaults.checks_sample_rate, PROVING_RATE);

/**
 * Whether a run is selected: the first eight bytes of the SHA-256 over the UTF-8 text
 * `{caseId}\n{requirementId}\n{inputHash}`, read as a big-endian integer over 2^64, below `rate`.
 * `requirementId` is the Requirement's id in the definition.
 */
export function selected(
  caseId: string,
  requirementId: string,
  inputHash: string,
  rate: number,
): boolean {
  const head = BigInt(`0x${sha256Hex(`${caseId}\n${requirementId}\n${inputHash}`).slice(0, 16)}`);
  return Number(head) / 2 ** 64 < rate;
}
