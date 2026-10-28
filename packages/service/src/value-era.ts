import { AsyncLocalStorage } from "node:async_hooks";
import type { CheckOptions } from "@ofrecord/schemas/value-checks";

/**
 * How the request being run judges email and phone values (records-lists review S1): strictly from
 * API version 2026-10-21; as 2026-10-11 did for a caller pinned to it (the registry runs its request
 * under `lenient`), and for an import's Undo putting back a value stored before the check.
 */
const era = new AsyncLocalStorage<CheckOptions>();

/** The options every value check in this request takes. */
export const valueCheckOptions = (): CheckOptions => era.getStore() ?? {};

/** Runs `fn` with email and phone values stored as any text, as 2026-10-11 stored them. */
export const withLenientContacts = <T>(fn: () => T): T => era.run({ contacts: "lenient" }, fn);
