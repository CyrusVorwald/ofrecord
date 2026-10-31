/**
 * Compares strings by UTF-16 code unit: the one order for every tie-break and sorted list, which
 * never depends on a locale or a host's ICU version (DECISIONS.md, order is by code unit). Where the
 * database pages text it uses the C collation, which agrees with it on everything but supplementary
 * characters.
 */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
