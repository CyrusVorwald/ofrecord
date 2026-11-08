// A UUID's text, without zod, so the browser, the engine, the service and the contracts read one
// pattern (inputs.ts `rowId` is its zod form).

/**
 * A UUID as `rowId` (zod's `z.uuid()`) reads one, as regular-expression source: RFC 9562's version
 * 1 to 8 with its variant, in either case, or its two special forms, the Nil UUID of all zeros
 * (section 5.9) and the Max UUID of all f's (section 5.10), in lower case as zod takes them. Ids are
 * compared in lower case, the form Postgres answers, so a caller that keeps a matched id lowers it.
 */
export const UUID =
  "(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)";

/**
 * `UUID` in lower case only: an id written inside a key the database stores and checks in lower case
 * (an inbox group, an unsent text's place, a list's key, an Attribute as a list's key), where an id in
 * upper case would pass the contract and fail the check, or never match the id it names.
 */
export const LOWER_UUID =
  "(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)";

const WHOLE = new RegExp(`^${UUID}$`);

/** Whether a string is a row's id as `rowId` reads one; the one test for a UUID. */
export const isRowId = (value: string): boolean => WHOLE.test(value);
