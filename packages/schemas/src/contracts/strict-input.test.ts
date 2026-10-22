import { describe, expect, it } from "vitest";
import { z } from "zod";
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
  // One loop through the public parse, which a walk of zod's internals would miss for an input
  // that is no object at its root; a failure still names each contract.
  it("refuses, in every input, a field it does not know", () => {
    const keeps = contracts.filter((c) => {
      const issues = c.input.safeParse({ onBehalfOf: "x" }).error?.issues ?? [];
      return !issues.some(
        (i) =>
          i.code === "unrecognized_keys" && i.path.length === 0 && i.keys.includes("onBehalfOf"),
      );
    });
    expect(keeps.map((c) => c.name)).toEqual([]);
  });

  it("holds every object in every input strict, nested ones too", () => {
    const loose = contracts.flatMap((c) => looseObjects(c.input).map((path) => `${c.name}${path}`));
    expect(loose).toEqual([]);
  });

  // The walk reads zod's internals, so it must find a loose object where one is, or it passes by
  // finding nothing after a zod upgrade.
  it("finds a loose object at the root and nested", () => {
    expect(looseObjects(z.object({ a: z.object({}).loose() }))).toEqual(["(input)", ".a"]);
    expect(looseObjects(z.strictObject({ a: z.strictObject({}) }))).toEqual([]);
  });
});
