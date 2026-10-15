/**
 * Every enum a response carries is open (ADR 0015, section 7; docs/api-surface.md, API versions):
 * the document lists the reserved value `unknown` beside its values, so a generated client handles
 * a value newer than it knows, which a caller pinned to an older API version receives as `unknown`.
 * The server stays strict about what it stores: the zod outputs list only the real values, and a
 * stored value outside them still fails the read. A request never lists `unknown`, since the server
 * refuses it there: a component a request and a response share is copied for the response side as
 * `<Name>Read`. An enum of one value is a literal, such as a union member's `kind`, and stays closed.
 * An opened enum says so (`x-ofrecord-open-enum`), as Zalando's `x-extensible-enum` and Stripe's
 * open enums do, so the API check (`pnpm api:compat`) takes a value added to it as the addition it
 * is, and still fails one added to an enum that stayed closed.
 */
type Json = unknown;
interface Document {
  paths?: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, Json>; responses?: Record<string, Json> };
}
interface Operation {
  parameters?: Json;
  requestBody?: Json;
  responses?: Record<string, Json>;
}

const UNKNOWN = "unknown";
const OPEN_ENUM = "x-ofrecord-open-enum";
const REF = "#/components/schemas/";

const isObject = (v: Json): v is Record<string, Json> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** An enum of two values or more, of text (null aside), that does not list `unknown` yet. */
const openable = (values: Json): values is (string | null)[] =>
  Array.isArray(values) &&
  values.every((v) => typeof v === "string" || v === null) &&
  values.filter((v) => typeof v === "string").length >= 2 &&
  !values.includes(UNKNOWN);

/** Calls `visit` on every node under `node`, objects and arrays alike. */
function walk(node: Json, visit: (n: Record<string, Json>) => void): void {
  if (Array.isArray(node)) for (const n of node) walk(n, visit);
  else if (isObject(node)) {
    visit(node);
    for (const v of Object.values(node)) walk(v, visit);
  }
}

const refName = (n: Record<string, Json>) =>
  typeof n.$ref === "string" && n.$ref.startsWith(REF) ? n.$ref.slice(REF.length) : undefined;

/** The components `roots` reach, through every `$ref`. */
function reached(roots: Json[], schemas: Record<string, Json>): Set<string> {
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length) {
    walk(queue.pop(), (n) => {
      const name = refName(n);
      if (name && !seen.has(name)) {
        seen.add(name);
        queue.push(schemas[name]);
      }
    });
  }
  return seen;
}

/** The components whose shape changes when opened: an openable enum in them or in one they reach. */
function needingOpen(schemas: Record<string, Json>): Set<string> {
  const direct = (name: string) => {
    let found = false;
    walk(schemas[name], (n) => {
      if (openable(n.enum)) found = true;
    });
    return found;
  };
  const needs = new Set(Object.keys(schemas).filter(direct));
  for (let grew = true; grew; ) {
    grew = false;
    for (const name of Object.keys(schemas)) {
      if (needs.has(name)) continue;
      if ([...reached([schemas[name]], schemas)].some((r) => needs.has(r))) {
        needs.add(name);
        grew = true;
      }
    }
  }
  return needs;
}

/** The document with every response enum open; the input is not changed. */
export function openResponseEnums<D extends object>(given: D): D {
  const input = given as Document;
  const doc = structuredClone(input);
  const original = input.components?.schemas ?? {};
  const schemas = doc.components?.schemas ?? {};
  const operations = Object.values(doc.paths ?? {}).flatMap((p) => Object.values(p));
  const requestSide = reached(
    operations.flatMap((op) => [op.parameters, op.requestBody]),
    schemas,
  );
  const needs = needingOpen(schemas);
  const renamed = new Map<string, string>();

  const openComponent = (name: string): string => {
    const known = renamed.get(name);
    if (known) return known;
    const target = requestSide.has(name) ? `${name}Read` : name;
    if (target !== name && target in original) {
      throw new Error(`The component ${target} already exists.`);
    }
    renamed.set(name, target);
    schemas[target] = open(original[name]);
    return target;
  };
  const open = (node: Json): Json => {
    if (Array.isArray(node)) return node.map(open);
    if (!isObject(node)) return node;
    const name = refName(node);
    if (name) return needs.has(name) ? { ...node, $ref: `${REF}${openComponent(name)}` } : node;
    const out = Object.fromEntries(Object.entries(node).map(([k, v]) => [k, open(v)]));
    if (openable(node.enum)) {
      out.enum = [...node.enum, UNKNOWN];
      out[OPEN_ENUM] = true;
    }
    return out;
  };

  for (const op of operations) {
    for (const [status, response] of Object.entries(op.responses ?? {})) {
      (op.responses as Record<string, Json>)[status] = open(response);
    }
  }
  // A response every write shares, such as Drafted, is a component an operation names by `$ref`:
  // its enums are a response's too (wave 6, the Draft reason `suggestion`).
  const shared = doc.components?.responses ?? {};
  for (const [name, response] of Object.entries(shared)) shared[name] = open(response);
  return doc as D;
}
