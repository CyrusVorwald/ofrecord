import { unwrapped } from "@ofrecord/schemas";
import { z } from "zod";

/**
 * The field a misspelled one most likely meant, as Stripe answers "Did you mean …?" for an unknown
 * parameter: the fields the contract names where it was sent, and of them the nearest by edit
 * distance, two edits at most.
 */

/** The schema under one step of a path: an object's field, a list's item, a lazy's own. */
function stepInto(schema: z.ZodType, key: string | number): z.ZodType | undefined {
  const s = innerOf(schema);
  if (s instanceof z.ZodObject) return (s.shape as Record<string, z.ZodType>)[String(key)];
  if (s instanceof z.ZodArray && typeof key === "number") return s.element as z.ZodType;
  return undefined;
}

/** A schema without what wraps it: optional, nullable, default, a pipe's input, a lazy's getter. */
function innerOf(schema: z.ZodType): z.ZodType {
  let s = unwrapped(schema);
  for (let depth = 0; depth < 8; depth += 1) {
    if (s instanceof z.ZodPipe) s = unwrapped(s.in as z.ZodType);
    else if (s instanceof z.ZodLazy) s = unwrapped(s.unwrap() as z.ZodType);
    else break;
  }
  return s;
}

/** The fields an object at `path` names, or none where the path reaches no object. */
export function fieldsAt(schema: z.ZodType, path: readonly (string | number)[]): string[] {
  let at: z.ZodType | undefined = schema;
  for (const key of path) {
    if (!at) return [];
    at = stepInto(at, key);
  }
  const s = at && innerOf(at);
  return s instanceof z.ZodObject ? Object.keys(s.shape) : [];
}

/** How many single-character insertions, deletions, or changes turn `a` into `b`. */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const change = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, change);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** The known field nearest `sent`, within two edits, or undefined. */
export function nearestField(sent: string, known: readonly string[]): string | undefined {
  let best: { name: string; distance: number } | undefined;
  for (const name of known) {
    const distance = editDistance(sent, name);
    if (distance <= 2 && (!best || distance < best.distance)) best = { name, distance };
  }
  return best?.name;
}
