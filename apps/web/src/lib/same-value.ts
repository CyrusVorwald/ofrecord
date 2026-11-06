import { hashKey } from "@tanstack/react-query";

/**
 * Whether two values hold the same, whatever order their keys were written in: compared as
 * TanStack Query compares two keys, by JSON with every plain object's keys sorted. An array keeps
 * its order, and a key set to undefined is the same as one left out, as it is once saved. As in
 * JSON, undefined in an array or alone is the same as null: both are empty.
 */
export const sameValue = (a: unknown, b: unknown): boolean => hashKey([a]) === hashKey([b]);
