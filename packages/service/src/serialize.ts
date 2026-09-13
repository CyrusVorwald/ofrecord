/** Wire values: Dates become ISO strings, bigint counts become numbers; everything else passes through. */
export function serialize<T>(value: T): T {
  if (value instanceof Date) return value.toISOString() as unknown as T;
  if (typeof value === "bigint") return Number(value) as unknown as T;
  if (Array.isArray(value)) return value.map(serialize) as unknown as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, serialize(v)]),
    ) as T;
  }
  return value;
}
