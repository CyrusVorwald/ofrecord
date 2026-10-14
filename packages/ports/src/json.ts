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
