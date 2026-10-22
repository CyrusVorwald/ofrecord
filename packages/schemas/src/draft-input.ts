// Plain functions with no zod, for the browser and the service alike, so the page and the server
// compare a Draft by one rule.

/**
 * What the person reviewed of a Draft's input: all of it but the case's version the act expects,
 * which the Draft's base holds and sending supplies (ADR 0013, section 5). The page sends a
 * Draft's input without it, so the server's check that the input is the one shown, the record of
 * whether the person edited it, and the hash a retry finds its Draft by all leave it out.
 */
export function reviewedInput(input: Record<string, unknown>): Record<string, unknown> {
  const { expected_version: _version, ...rest } = input;
  return rest;
}

/** Equal JSON values, members in any order. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const entries = (x: object) => Object.entries(x).filter(([, v]) => v !== undefined);
  const left = entries(a);
  const right = new Map(entries(b));
  return (
    left.length === right.size && left.every(([k, v]) => right.has(k) && sameJson(v, right.get(k)))
  );
}

/** Whether two inputs of a Draft are the same act as the person reviews it (`reviewedInput`). */
export const sameReviewedInput = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  sameJson(reviewedInput(a), reviewedInput(b));
