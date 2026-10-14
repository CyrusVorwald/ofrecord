import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { contracts } from "./index.ts";

type Schema = z.core.$ZodType;
interface Def {
  type: string;
  shape?: Record<string, Schema>;
  catchall?: Schema;
  getter?: () => Schema;
  [key: string]: unknown;
}

/** The schemas a schema holds: wrapped, piped, listed, or a lazy one's target. */
function inner(schema: Schema): Schema[] {
  const def = schema._zod.def as Def;
  const one = ["innerType", "in", "out", "left", "right", "element", "keyType", "valueType", "rest"]
    .map((k) => def[k])
    .filter((s): s is Schema => typeof s === "object" && s !== null && "_zod" in s);
  const many = ["options", "items"].flatMap((k) =>
    Array.isArray(def[k]) ? (def[k] as Schema[]) : [],
  );
  return [
    ...one,
    ...many,
    ...Object.values(def.shape ?? {}),
    ...(def.type === "lazy" && def.getter ? [def.getter()] : []),
  ];
}

/** The path of each object reachable from `root` that keeps a field it does not name. */
function looseObjects(root: Schema): string[] {
  const seen = new Set<Schema>();
  const loose: string[] = [];
  const visit = (schema: Schema, path: string) => {
    if (seen.has(schema)) return;
    seen.add(schema);
    const def = schema._zod.def as Def;
    if (def.type === "object") {
      if (def.catchall?._zod.def.type !== "never") loose.push(path || "(input)");
      for (const [key, field] of Object.entries(def.shape ?? {})) visit(field, `${path}.${key}`);
      return;
    }
    for (const child of inner(schema)) visit(child, path);
  };
  visit(root, "");
  return loose;
}

/**
 * Every contract input is strict (ADR 0015, section 11): a field it does not name is refused, never
 * dropped, so a client that sends `on_behalf_of` to a deployment that does not know it learns so
 * rather than having its request recorded as something else.
 */
describe("strict input", () => {
  it.each(contracts.map((c) => [c.name, c] as const))(
    "%s refuses a field it does not know",
    (_, c) => {
      const parsed = c.input.safeParse({ onBehalfOf: "x" });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues).toContainEqual(
        expect.objectContaining({ code: "unrecognized_keys", keys: ["onBehalfOf"], path: [] }),
      );
    },
  );

  it("holds every object in every input strict, nested ones too", () => {
    const loose = contracts.flatMap((c) => looseObjects(c.input).map((path) => `${c.name}${path}`));
    expect(loose).toEqual([]);
  });
});
