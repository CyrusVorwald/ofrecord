// A UUID's text, without zod, so the browser, the engine, the service and the contracts read one
// pattern (inputs.ts `rowId` is its zod form).

/**
 * A UUID as `rowId` reads one, as regular-expression source: RFC 9562's version 1 to 8 and its
 * variant, in either case. Ids are compared in lower case, the form Postgres answers, so a caller
 * that keeps a matched id lowers it.
 */
export const UUID =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}";

const WHOLE = new RegExp(`^${UUID}$`);

/** Whether a string is a row's id as `rowId` reads one; the one test for a UUID. */
export const isRowId = (value: string): boolean => WHOLE.test(value);
