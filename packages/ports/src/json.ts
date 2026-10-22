import type { z } from "zod";
import { PortError } from "./errors.ts";

/**
 * Reading a platform's JSON after its signature or token holds, as the chat adapters do: an object,
 * a non-empty string, a value at a path. Kept here because adapters may not import each other.
 */
export type JsonObject = Record<string, unknown>;

export const isJsonObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The value when it is a non-empty string, else undefined. */
export const textOf = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined;

/** The value at `path` inside `v`, through objects only. */
export const jsonAt = (v: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((x, key) => (isJsonObject(x) ? x[key] : undefined), v);

/**
 * A vendor's answer read through `schema`, which names only the fields the adapter relies on, so a
 * missing or mistyped one fails here, at the boundary, as `provider_error` naming `who` (never the
 * body), and not later as the text "undefined" or an Invalid Date.
 */
export function vendorShape<S extends z.ZodType>(
  schema: S,
  value: unknown,
  who: string,
): z.output<S> {
  const read = schema.safeParse(value);
  if (!read.success)
    throw new PortError("provider_error", `The ${who} answered a body OfRecord cannot read.`);
  return read.data;
}
