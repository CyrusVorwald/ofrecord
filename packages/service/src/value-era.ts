import { AsyncLocalStorage } from "node:async_hooks";
import type { ApiVersion } from "@ofrecord/schemas/api-versions";
import { type CheckOptions, contactChecksSince } from "@ofrecord/schemas/value-checks";

/**
 * How the request being run judges email and phone values (records-lists review S1, R2-N1): by the
 * API version the request was made at, read against the version the check arrived in, so a caller
 * pinned earlier keeps the rules it was written against (ADR 0015, section 2); and leniently for an
 * import's Undo putting back a value stored before the check.
 */
const era = new AsyncLocalStorage<CheckOptions>();

/** The options every value check in this request takes. */
export const valueCheckOptions = (): CheckOptions => era.getStore() ?? {};

/** Runs `fn` with email and phone values stored as any text, as 2026-10-11 stored them. */
export const withLenientContacts = <T>(fn: () => T): T => era.run({ contacts: "lenient" }, fn);

/** Runs `fn` with the value checks of `version`: the newest when none is named. */
export const withChecksAt = <T>(version: ApiVersion | undefined, fn: () => T): T =>
  version !== undefined && version < contactChecksSince ? withLenientContacts(fn) : fn();
