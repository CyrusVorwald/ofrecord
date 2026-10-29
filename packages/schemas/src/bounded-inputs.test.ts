import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { boundedDepth, boundedRecord, nestedPast } from "./bounded.ts";
import { contracts } from "./contracts/index.ts";
import { SelectOptions } from "./form.ts";
import { OPTIONS_MAX } from "./limits.ts";
import { optionsOf } from "./value-checks.ts";

type Json = { [key: string]: unknown };

/** Whether a JSON Schema node is a collection with no maximum: a list, or a map of any keys. */
const unboundedHere = (s: Json) => {
  if (s.type === "array") return s.maxItems === undefined;
  const map =
    (s.additionalProperties !== undefined && s.additionalProperties !== false) || s.propertyNames;
  return s.type === "object" && Boolean(map) && s.maxProperties === undefined;
};

/** The children of a JSON Schema node, each with the path it adds. */
function children(s: Json, path: string): [unknown, string][] {
  return Object.entries(s).flatMap(([key, value]): [unknown, string][] => {
    if (key === "$defs" || typeof value !== "object" || value === null) return [];
    if (key === "properties")
      return Object.entries(value).map(([name, child]) => [child, `${path}.${name}`]);
    if (Array.isArray(value)) return value.map((child, i) => [child, `${path}[${i}]`]);
    return [[value, key === "items" ? `${path}[]` : path]];
  });
}

/**
 * The path of each collection in a JSON Schema with no maximum: an array with no `maxItems`, and an
 * object of any keys (a record) with no `maxProperties`. Each of `$defs` is walked once, by name.
 */
export function unbounded(schema: Json): string[] {
  const defs = (schema.$defs ?? {}) as Record<string, Json>;
  const seen = new Set<string>();
  const found: string[] = [];
  const queue: [unknown, string][] = [[schema, ""]];
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [node, path] = next;
    if (typeof node !== "object" || node === null) continue;
    const s = node as Json;
    if (typeof s.$ref === "string" && !seen.has(s.$ref)) {
      seen.add(s.$ref);
      const name = s.$ref.replace("#/$defs/", "");
      queue.push([defs[name], `$defs.${name}`]);
    }
    if (unboundedHere(s)) found.push(path || "(input)");
    queue.push(...children(s, path));
  }
  return found;
}

const inputSchema = (input: z.ZodType) =>
  z.toJSONSchema(input, { io: "input", unrepresentable: "any" }) as Json;

/**
 * Every list and map a request carries has a maximum (runtime R5-1): with none, a 4 MiB body of one
 * array is read item by item, about 2 s and 670 MB, before it is refused. Walked over each contract's
 * input as the API's document renders it, so a collection added without a maximum fails here.
 */
describe("bounded inputs", () => {
  it("bounds every collection in every contract's input", () => {
    const paths = contracts.flatMap((c) =>
      [...new Set(unbounded(inputSchema(c.input)))].map((p) => `${c.name} ${p}`),
    );
    expect(paths).toEqual([]);
  });

  // The walk reads JSON Schema's shape, so it must find an unbounded collection where one is.
  it("finds a list or a map with no maximum, nested and under a reference", () => {
    const Part = z.strictObject({ tags: z.array(z.string()) }).meta({ id: "TestPart" });
    expect(
      unbounded(
        inputSchema(
          z.strictObject({
            ids: z.array(z.string()).max(5),
            values: z.record(z.string(), z.number()),
            parts: z.array(Part).max(5),
          }),
        ),
      ),
    ).toEqual([".values", "$defs.TestPart.tags"]);
  });
});

describe("bounded records and depth", () => {
  const values = boundedRecord(z.string(), z.number(), 3);

  it("refuses a map past its maximum with one problem, before reading its values", () => {
    const many = Object.fromEntries(Array.from({ length: 100_000 }, (_, i) => [`k${i}`, "no"]));
    expect(values.safeParse(many).error?.issues).toEqual([
      expect.objectContaining({ code: "too_big", maximum: 3, message: "Enter at most 3 values." }),
    ]);
    expect(values.parse({ a: 1, b: 2, c: 3 })).toEqual({ a: 1, b: 2, c: 3 });
    expect(values.safeParse({ a: "no" }).error?.issues[0]?.path).toEqual(["a"]);
  });

  it("keeps the map's own input and output types, so a client's types do not change", () => {
    expectTypeOf<z.input<typeof values>>().toEqualTypeOf<Record<string, number>>();
    expectTypeOf<z.output<typeof values>>().toEqualTypeOf<Record<string, number>>();
  });

  it("counts nesting without recursion, past what a recursive walk survives", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 1_000_000; i++) deep = [deep];
    expect(nestedPast(deep, 64)).toBe(true);
    expect(nestedPast({ a: [{ b: 1 }] }, 3)).toBe(false);
    expect(nestedPast({ a: [{ b: {} }] }, 3)).toBe(true);
    const tree: z.ZodType<unknown> = boundedDepth(
      z.union([
        z.literal(1),
        z.strictObject({
          get not() {
            return tree;
          },
        }),
      ]),
      4,
    );
    expect(tree.safeParse({ not: { not: 1 } }).success).toBe(true);
    expect(tree.safeParse(deep).error?.issues).toEqual([
      expect.objectContaining({ message: "This nests too deeply: at most 4 levels.", path: [] }),
    ]);
  });
});

describe("stored data and request limits", () => {
  it("reads a stored select past the request's maximum whole, never as no options", () => {
    const options = Array.from({ length: OPTIONS_MAX + 1 }, (_, i) => ({
      id: `o${i}`,
      label: `Option ${i}`,
    }));
    expect(SelectOptions.safeParse(options).error?.issues).toEqual([
      expect.objectContaining({ message: "A field offers at most 5,000 options." }),
    ]);
    expect(optionsOf({ options })).toHaveLength(OPTIONS_MAX + 1);
  });
});
