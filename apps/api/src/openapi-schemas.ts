import { z } from "zod";

/** Where the document keeps each named shape. */
export const REF = "#/components/schemas/";

type Json = unknown;
export type Node = Record<string, Json>;
const isNode = (v: Json): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);

/** The schemas of one document: each operation's, and the named shapes they refer to. */
export interface Schemas {
  /** A request's schema, as a client sends it. */
  input(schema: z.ZodType): Json;
  /** A response's schema, as the server answers it. */
  output(schema: z.ZodType): Json;
  /** Makes a shape with a zod `id` a component, referred to by that id. */
  reference(schema: z.ZodType): void;
  /** A component for a shape with no `id`, written out whole. */
  named(name: string, schema: z.ZodType): void;
  /**
   * Every component, by name, once each operation (its parameters, request body, and responses,
   * in the order given) is written as the document writes it.
   */
  all(operations: readonly Node[]): Record<string, Json>;
}

type ZodLike = {
  _zod: { def: Record<string, unknown>; parent?: unknown };
  safeParse(v: unknown): { success: boolean };
};

/**
 * Marks a copy of a named shape made by adding to it (`since(ResolvedHome, …)`, a refinement): the
 * document has always written such a copy out whole, with what it adds, not as a reference.
 */
const COPY = "x-ofrecord-copy";
type OverrideContext = { zodSchema: ZodLike; jsonSchema: Node };

const defOf = (schema: unknown) => (schema as ZodLike)._zod.def;

/**
 * What zod's JSON Schema says differently from what the document has always said, written as the
 * document says it (quality api A-3), so the document is the one every released snapshot was taken
 * of and `pnpm api:compat` reads the same contract in it:
 * - an object a contract leaves open stays open: zod's output mode closes every object, and an
 *   envelope's `allOf: [result, { meta }]` would then admit no body at all, against ADR 0015's
 *   additive fields. Only `z.strictObject` (a `catchall` of never) is closed;
 * - a field is required when it cannot be left out: one with a default, one that takes any value,
 *   or an exact optional one (`exactOptional`, which may be absent but never `undefined`) may be, in
 *   a request or a response alike;
 * - a union of unions is one list of its choices, a nested union's, a named one's, and a nullable
 *   union's alike (`anyOf: [...its choices, { type: "null" }]`);
 * - a copy of a named shape made by adding to it is written out whole (see `COPY`);
 * - a record over an enum's keys is an object with each key a field, each required as zod says
 *   (every key of a record, none of a partial record's), and a partial record is closed;
 * - a literal is a one-value `enum`, which `pnpm api:compat`'s open-enum rules read, not `const`;
 * - a template's text part is any characters, `.*`;
 * - a format zod checks by its own pattern (`uuid`, `date-time`, `email`) names the format alone;
 * - an integer zod bounds only by JavaScript's safe range carries no bound.
 * Five more say what the released snapshots say though it is wrong, until both dated snapshots are
 * rewritten with the correction (queued after wave 7; quality api A-3 review):
 * - a pattern's flags follow it (`^(https?:|mailto:)/i`, which no link matches);
 * - a literal of several values names its first alone (`percentiles`, which takes 25, 50, 75, 90
 *   and 95);
 * - a coerced value takes null (`list-transcript-segments`'s `after`);
 * - a named shape first met as nullable takes null itself, so its other references admit a null
 *   the server never sends or takes (`nullableAsFirstMet`);
 * - a nullable reference to a named union is bare, though the union has no null choice, so the
 *   document forbids the null `set-view-preference`'s `filter` takes to reset to the View's filter.
 */
function documented(io: "input" | "output") {
  return ({ zodSchema, jsonSchema: json }: OverrideContext) => {
    const def = zodSchema._zod.def;
    for (const rule of rules) rule(json, def, zodSchema, io);
  };
}

type Def = Record<string, unknown>;
type Rule = (json: Node, def: Def, schema: ZodLike, io: "input" | "output") => void;

const openObject: Rule = (json, def) => {
  if (def.type !== "object" || !isNode(json.properties)) return;
  if (def.catchall === undefined) delete json.additionalProperties;
  const shape = def.shape as Record<string, ZodLike>;
  // An exact optional field refuses undefined, so it is read by its own type; one wrapped again
  // (`.exactOptional().nullable()`) would read as required, and no contract writes one.
  const mayLeaveOut = (field: ZodLike | undefined) =>
    field?._zod.def.type === "optional" || field?.safeParse(undefined).success;
  const required = Object.keys(shape).filter((k) => !mayLeaveOut(shape[k]));
  if (required.length) json.required = required;
  else delete json.required;
};

const unionOfUnions: Rule = (json, def, _, io) => {
  if (def.type !== "union" || !Array.isArray(json.anyOf)) return;
  const members = json.anyOf;
  json.anyOf = (def.options as unknown[]).flatMap((option, i) =>
    isUnion(option) ? (choicesOf(option, io) ?? [members[i]]) : [members[i]],
  );
};

/**
 * A union, or a union behind a depth limit (`boundedDepth`, runtime R5-1): a pipe that checks the
 * input and passes it on unchanged, which the document writes as the union it passes to.
 */
function isUnion(schema: unknown): boolean {
  const def = defOf(schema);
  if (def.type === "union") return true;
  return def.type === "pipe" && defOf(def.in).type === "transform" && isUnion(def.out);
}

const nullableUnion: Rule = (json, def, _, io) => {
  if (def.type !== "nullable" || !isUnion(def.innerType) || idOf(def.innerType)) return;
  const inner = choicesOf(def.innerType, io);
  if (inner) json.anyOf = [...inner, { type: "null" }];
};

const copyOfNamed: Rule = (json, _, schema) => {
  const copy = schema._zod.parent !== undefined && !idOf(schema);
  if (copy && (typeof json.$ref === "string" || nullRef(json) !== undefined)) json[COPY] = true;
};

const recordOfKeys: Rule = (json, def) => {
  const keys = isNode(json.propertyNames) ? json.propertyNames.enum : undefined;
  if (def.type !== "record" || !Array.isArray(keys)) return;
  const value = json.additionalProperties;
  // zod requires every key of a record over an enum, and none of a partial record's.
  const required = json.required;
  for (const key of Object.keys(json)) delete json[key];
  json.type = "object";
  json.properties = Object.fromEntries(keys.map((k) => [String(k), structuredClone(value)]));
  if (Array.isArray(required) && required.length) json.required = required;
  // A partial record, which a request carries, refuses any other key as a strict object does; a
  // whole record, which an answer carries, stays open to a kind added later. A named shape is
  // written as a client sends it, so the document's `io` cannot tell the two apart.
  if (def.partial === true) json.additionalProperties = false;
};

/** As released: the flags after the pattern. */
const flaggedPattern: Rule = (json, def) => {
  if (typeof json.pattern !== "string") return;
  const checks = Array.isArray(def.checks) ? (def.checks as ZodLike[]) : [];
  const flagged = checks
    .map((c) => c._zod.def.pattern)
    .find((r): r is RegExp => r instanceof RegExp && r.flags !== "" && r.source === json.pattern);
  if (flagged) json.pattern = `${flagged.source}/${flagged.flags}`;
};

const literal: Rule = (json, def) => {
  // As released: a literal of several values names its first alone.
  if (def.type === "literal" && Array.isArray(def.values) && def.values.length > 1)
    json.enum = [def.values[0]];
  if ("const" in json) {
    json.enum = [json.const];
    delete json.const;
  }
};

const templateText: Rule = (json, def) => {
  if (def.type === "template_literal" && typeof json.pattern === "string")
    json.pattern = json.pattern.replaceAll("[\\s\\S]{0,}", ".*");
};

const formatAlone: Rule = (json, def) => {
  const pattern = def.pattern instanceof RegExp ? def.pattern.source : undefined;
  if (typeof json.format === "string" && pattern !== undefined && json.pattern === pattern)
    delete json.pattern;
};

const unboundedInteger: Rule = (json) => {
  if (json.type !== "integer") return;
  if (json.minimum === Number.MIN_SAFE_INTEGER) delete json.minimum;
  if (json.maximum === Number.MAX_SAFE_INTEGER) delete json.maximum;
};

/** As released: a coerced value takes null (`Number(null)` is 0). */
const coercedNull: Rule = (json, def, schema) => {
  if (def.coerce === true && typeof json.type === "string" && schema.safeParse(null).success)
    json.type = [json.type, "null"];
};

const rules: Rule[] = [
  openObject,
  unionOfUnions,
  nullableUnion,
  copyOfNamed,
  recordOfKeys,
  flaggedPattern,
  literal,
  templateText,
  formatAlone,
  unboundedInteger,
  coercedNull,
];

/** The unions whose choices are being read, so one met again inside itself is not read again. */
const reading = new Set<unknown>();

/**
 * A union's choices, as its own conversion writes them, to list in the union that has it as a
 * choice; a copy of a named union (`QueryFilter.superRefine(…)`) has its named union's.
 */
function choicesOf(union: unknown, io: "input" | "output"): Json[] | undefined {
  let named = union as ZodLike;
  while (!idOf(named) && named._zod.parent) named = named._zod.parent as ZodLike;
  const target = idOf(named) ? named : union;
  if (reading.has(target)) return undefined;
  reading.add(target);
  try {
    const out = convertWhole(target as z.ZodType, io);
    const id = idOf(target);
    const body = id && isNode(out.$defs) ? out.$defs[id] : out;
    return isNode(body) && Array.isArray(body.anyOf) ? body.anyOf : undefined;
  } finally {
    reading.delete(target);
  }
}

const idOf = (schema: unknown) => z.globalRegistry.get(schema as z.ZodType)?.id;

const convertWhole = (schema: z.ZodType, io: "input" | "output") =>
  z.toJSONSchema(schema, {
    metadata: z.globalRegistry,
    io,
    override: documented(io) as never,
  }) as Node;

const isNull = (n: Json) => isNode(n) && n.type === "null" && Object.keys(n).length === 1;

/** The reference a nullable reference (`anyOf: [<the reference>, { type: "null" }]`) makes. */
function nullRef(node: Node): string | undefined {
  const members = node.anyOf;
  if (!Array.isArray(members) || members.length !== 2 || !members.some(isNull)) return undefined;
  const value = members.find((m) => !isNull(m));
  return isNode(value) && typeof value.$ref === "string" ? value.$ref : undefined;
}

/** The keywords that say what a value may be; any other (`description`, `x-ofrecord-…`) only says about it. */
const ASSERTIONS = new Set([
  "type",
  "enum",
  "const",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "items",
  "prefixItems",
  "anyOf",
  "allOf",
  "oneOf",
  "not",
  "$ref",
  "pattern",
  "format",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minItems",
  "maxItems",
  "uniqueItems",
]);

/** A shape that also takes null: a second type, `null` among an enum's values, or a last choice. */
function withNull(node: Node): Node {
  if (typeof node.type === "string")
    return {
      ...node,
      type: [node.type, "null"],
      ...(Array.isArray(node.enum) ? { enum: [...node.enum, null] } : {}),
    };
  if (Array.isArray(node.anyOf)) return { ...node, anyOf: [...node.anyOf, { type: "null" }] };
  throw new Error(`A shape with no one type cannot take null: ${JSON.stringify(node)}`);
}

/**
 * A nullable shape as the document has always said it: a value of one type takes `null` as a
 * second type, an enum lists `null` among its values, and a value of any type stays `{}`, which
 * holds null already. A reference keeps `anyOf: [<the reference>, { type: "null" }]`, since a
 * reference cannot take a second type.
 */
function nullable(node: Node): Node {
  const { anyOf: members, ...about } = node;
  if (!Array.isArray(members) || members.length !== 2) return node;
  if (Object.keys(about).some((k) => ASSERTIONS.has(k) || k === COPY)) return node;
  const value = members.find((m) => !isNull(m));
  if (!members.some(isNull) || !isNode(value) || "$ref" in value) return node;
  if (Object.keys(value).length === 0) return about;
  if (typeof value.type !== "string") return node;
  return { ...withNull(value), ...about };
}

/** A record's keys are text already; zod says so again (`propertyNames`), the document never has. */
const textKeys = (n: Json) => isNode(n) && n.type === "string" && Object.keys(n).length === 1;

/**
 * The tree as the document writes it: every `$ref` to zod's local `$defs` rewritten to the
 * component it names, and each nullable shape as `nullable` says.
 */
function referred(node: Json, seen: (id: string) => void): Json {
  if (Array.isArray(node)) return node.map((n) => referred(n, seen));
  if (!isNode(node)) return node;
  const out: Node = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "$ref" && typeof value === "string" && value.startsWith("#/$defs/")) {
      const id = value.slice("#/$defs/".length);
      seen(id);
      out.$ref = `${REF}${id}`;
    } else if (key === "propertyNames" && textKeys(value)) {
      // left out
    } else out[key] = referred(value, seen);
  }
  return nullable(choices(out));
}

/**
 * zod writes a union of bare types as one list of types (`type: ["boolean", "string"]`); the
 * document has always said it as the union it is, each type a choice, null the last.
 */
function choices(node: Node): Node {
  const { type, ...rest } = node;
  if (!Array.isArray(type)) return node;
  const types = type.filter((t) => t !== "null");
  if (types.length < 2) return node;
  return {
    ...rest,
    anyOf: [...types, ...(type.includes("null") ? ["null"] : [])].map((t) => ({ type: t })),
  };
}

/**
 * The registered shape of each id, as zod's global registry holds it. `_idmap` is zod's own field,
 * not its API; a zod that renames it leaves every component unfound, which `settle` refuses loudly
 * ("No zod schema is registered as …"), so an upgrade cannot pass with a wrong document.
 */
const registered = () => (z.globalRegistry as unknown as { _idmap: Map<string, z.ZodType> })._idmap;

/**
 * The document's schemas, converted by zod's own JSON Schema (`z.toJSONSchema`). Each shape with a
 * zod `id` is converted once, as its own root, into `components.schemas`; an operation's schema
 * keeps only its references to those ids and drops the `$defs` zod wrote beside it. zod names a
 * shape it had to lift out of a cycle entered from elsewhere `__schemaN`, a name that means another
 * shape in each conversion, so one an operation still refers to is refused.
 */
export function schemaComponents(): Schemas {
  const components: Record<string, Json> = {};
  const pending: string[] = [];
  const want = (id: string) => {
    if (id.startsWith("__schema"))
      throw new Error(`A schema refers to ${id}, a shape zod lifted out of a cycle.`);
    if (!(id in components) && !pending.includes(id)) pending.push(id);
  };
  const convert = (schema: z.ZodType, io: "input" | "output") => {
    const { $schema: _, $defs: __, ...root } = convertWhole(schema, io);
    return referred(root, want);
  };
  const settle = () => {
    for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
      const schema = registered().get(id);
      if (!schema) throw new Error(`No zod schema is registered as ${id}.`);
      // A named shape is written as a client sends it, as the document always has: a field that
      // transforms what it takes (`NewCheck.advice`) by what it takes.
      const { $defs } = convertWhole(schema, "input") as { $defs?: Record<string, Json> };
      // A copy with its own id (`CountCoverage`, `QueryCoverage.meta(...)`) is written whole too.
      let body = $defs?.[id];
      while (isNode(body) && Object.keys(body).length === 1 && typeof body.$ref === "string")
        body = $defs?.[body.$ref.slice("#/$defs/".length)];
      components[id] = referred(body, want);
    }
  };
  return {
    input: (schema) => convert(schema, "input"),
    output: (schema) => convert(schema, "output"),
    reference(schema) {
      const id = z.globalRegistry.get(schema)?.id;
      if (!id) throw new Error("A component needs a zod id.");
      want(id);
    },
    named(name, schema) {
      const { $schema: _, ...whole } = z.toJSONSchema(schema, { io: "output" }) as Node;
      components[name] = whole;
    },
    all(operations) {
      settle();
      const whole = (node: Json): Json => copiesWritten(node, components);
      for (const id of Object.keys(components)) components[id] = whole(components[id]);
      for (const op of operations) for (const key of Object.keys(op)) op[key] = whole(op[key]);
      nullableAsFirstMet(operations, components);
      return components;
    },
  };
}

/** Each marked copy of a named shape written out whole, with what it adds (see `COPY`). */
function copiesWritten(node: Json, components: Record<string, Json>): Json {
  if (Array.isArray(node)) return node.map((n) => copiesWritten(n, components));
  if (!isNode(node)) return node;
  const out = Object.fromEntries(
    Object.entries(node).map(([k, v]) => [k, copiesWritten(v, components)]),
  );
  if (out[COPY] !== true) return out;
  const { [COPY]: _, $ref, anyOf, ...adds } = out;
  const nullableRef = nullRef(out);
  const ref = typeof $ref === "string" ? $ref : nullableRef;
  const body = components[String(ref).slice(REF.length)];
  if (!ref?.startsWith(REF) || !isNode(body)) throw new Error(`A copy of ${ref} has no shape.`);
  const shape = copiesWritten(structuredClone(body), components) as Node;
  return { ...(nullableRef ? withNull(shape) : shape), ...adds };
}

/**
 * Where a named shape takes null, as the document has always said it (and `pnpm api:compat` reads
 * every released snapshot by): the shape a document first meets as nullable, reading each
 * operation's parameters, request body, and responses in turn and each shape it meets as it meets
 * it, takes null itself, and every reference to it is bare; a shape first met as not nullable is
 * referred to as `anyOf: [<the reference>, { type: "null" }]` where it is nullable. The order is
 * the generator's this document replaced (zod-to-openapi 9), whose snapshots are the contract. The
 * bare forms are two of the known-wrong spots `documented` lists, and go with them.
 */
function nullableAsFirstMet(operations: readonly Node[], components: Record<string, Json>) {
  const nullables = new Set<string>();
  for (const [id, nullable] of firstMet(operations, components)) {
    const shape = components[id] as Node;
    if (nullable) nullables.add(`${REF}${id}`);
    if (nullable && !Array.isArray(shape.anyOf)) components[id] = withNull(shape);
  }
  // As released, and wrong (the fifth spot in `documented`'s list): a nullable reference to a
  // union is bare, though the union takes no null (`set-view-preference`'s `filter`).
  for (const [id, shape] of Object.entries(components))
    if (isNode(shape) && Array.isArray(shape.anyOf)) nullables.add(`${REF}${id}`);
  const bare = (node: Json): Json => {
    if (Array.isArray(node)) return node.map(bare);
    if (!isNode(node)) return node;
    const ref = nullRef(node);
    if (ref !== undefined && nullables.has(ref) && Object.keys(node).length === 1)
      return { $ref: ref };
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, bare(v)]));
  };
  for (const id of Object.keys(components)) components[id] = bare(components[id]);
  for (const op of operations) for (const key of Object.keys(op)) op[key] = bare(op[key]);
}

/** Each named shape, in the order the document meets it, and whether it is nullable there. */
function firstMet(operations: readonly Node[], components: Record<string, Json>) {
  const met = new Map<string, boolean>();
  const meet = (ref: string, nullable: boolean) => {
    const id = ref.slice(REF.length);
    if (!ref.startsWith(REF) || met.has(id)) return;
    met.set(id, nullable);
    walk(components[id]);
  };
  function walk(node: Json) {
    if (Array.isArray(node)) node.forEach(walk);
    else if (!isNode(node)) return;
    else if (nullRef(node) !== undefined) meet(nullRef(node) as string, true);
    else if (typeof node.$ref === "string") meet(node.$ref, false);
    else for (const value of Object.values(node)) walk(value);
  }
  for (const op of operations) {
    const parameters = Array.isArray(op.parameters) ? op.parameters : [];
    for (const at of ["query", "path", "header"])
      walk(parameters.filter((p) => isNode(p) && p.in === at));
    walk(op.requestBody);
    walk(op.responses);
  }
  return met;
}
