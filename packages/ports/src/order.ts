/**
 * Compares strings by UTF-16 code unit, never by locale (DECISIONS.md, order is by code unit). The
 * schemas package owns the product's `byCodeUnit`; ports and the adapters import no workspace
 * package, so this one line is theirs.
 */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
