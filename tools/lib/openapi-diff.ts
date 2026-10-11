/**
 * The breaking-change check of ADR 0019 (section 9): compares the OpenAPI document the registry
 * emits now against the snapshot committed for an API version, and finds what would break a client
 * written against the snapshot. Direction-aware, as oasdiff's rules are: a request may only accept
 * more than it did, and a response may only say more than it did, never something else.
 *
 * Breaking: an operation removed or moved, its success status changed; an input field removed (the
 * inputs are strict, so a client that sends it is refused), newly required, or narrowed (a type, an
 * enum value, a bound, a pattern); an output field removed, newly optional, or widened (a type, a
 * new union member, an enum lifted). Additive, which must carry the API version it arrives in, later
 * than the snapshot's (`x-ofrecord-since`, or `x-ofrecord-enum-since` for an enum value): an
 * operation, an optional input field, an output field, an enum value.
 */
type Node = Record<string, unknown>;
interface Document {
  paths?: Record<string, Record<string, Node>>;
  components?: { schemas?: Record<string, Node>; parameters?: Record<string, Node> };
}

export interface Finding {
  kind: "breaking" | "unmarked";
  /** The operation, and the field's path within it. */
  where: string;
  message: string;
}

const METHODS = ["get", "post", "put", "patch", "delete"];
const SINCE = "x-ofrecord-since";
const ENUM_SINCE = "x-ofrecord-enum-since";
const UNKNOWN = "unknown";

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === "string");

/** A schema with its `$ref` followed, within its own document. */
function resolve(doc: Document, node: unknown, seen = new Set<string>()): Node {
  if (!isNode(node)) return {};
  const ref = node.$ref;
  if (typeof ref !== "string" || seen.has(ref)) return node;
  seen.add(ref);
  const target = ref
    .replace(/^#\//, "")
    .split("/")
    .reduce<unknown>((at, part) => (isNode(at) ? at[part] : undefined), doc);
  return resolve(doc, target, seen);
}

/** The types a schema allows, `null` among them when nullable. */
const typesOf = (s: Node): Set<string> | undefined => {
  if (s.type === undefined) return undefined;
  const types = new Set(Array.isArray(s.type) ? strings(s.type) : [String(s.type)]);
  if (s.nullable === true) types.add("null");
  return types;
};

const later = (marked: unknown, than: string) => typeof marked === "string" && marked > than;

type Direction = "request" | "response";

/** What breaks when an enum changes: a request that takes fewer values, a response that may answer any. */
function enumProblem(
  ov: unknown[] | undefined,
  nv: unknown[] | undefined,
  dir: Direction,
): string | undefined {
  if (dir === "response") {
    return ov && !nv ? "may now answer any value, not only listed ones." : undefined;
  }
  if (!ov && nv) return "now takes only listed values.";
  const removed = ov && nv ? ov.filter((v) => !nv.includes(v)) : [];
  return removed.length ? `no longer takes ${removed.join(", ")}.` : undefined;
}

const MAXIMA = ["maxLength", "maximum", "maxItems", "exclusiveMaximum"];
const MINIMA = ["minLength", "minimum", "minItems", "exclusiveMinimum"];

/** How a request's bounds tightened: a maximum lowered or added, a minimum raised or added, a pattern or format new. */
function boundProblems(o: Node, n: Node): string[] {
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  const lowered = MAXIMA.filter((k) => {
    const [a, b] = [num(o[k]), num(n[k])];
    return b !== undefined && (a === undefined || b < a);
  }).map((k) => `${k} tightened to ${String(n[k])}.`);
  const raised = MINIMA.filter((k) => {
    const [a, b] = [num(o[k]), num(n[k])];
    // A length or count of at least zero says nothing new.
    const vacuous = b === 0 && (k === "minLength" || k === "minItems");
    return b !== undefined && (a === undefined ? !vacuous : b > a);
  }).map((k) => `${k} raised to ${String(n[k])}.`);
  const changed = ["pattern", "format"]
    .filter((k) => n[k] !== undefined && n[k] !== o[k])
    .map((k) => `${k} is now ${String(n[k])}.`);
  return [...lowered, ...raised, ...changed];
}

/** What breaks about a field the snapshot has: gone, newly required in a request, newly optional in a response. */
function fieldProblem(
  present: boolean,
  wasRequired: boolean,
  isRequired: boolean,
  dir: Direction,
): string | undefined {
  if (!present) return dir === "request" ? "is no longer accepted." : "is no longer answered.";
  if (dir === "request" && !wasRequired && isRequired) return "is now required.";
  if (dir === "response" && wasRequired && !isRequired) return "may now be absent.";
  return undefined;
}

class Differ {
  readonly findings: Finding[] = [];
  private readonly compared = new Set<string>();

  private readonly old: Document;
  private readonly now: Document;
  private readonly version: string;

  constructor(old: Document, now: Document, version: string) {
    this.old = old;
    this.now = now;
    this.version = version;
  }

  private add(kind: Finding["kind"], where: string, message: string) {
    this.findings.push({ kind, where, message });
  }

  /** An addition that must name the API version it arrives in. */
  private marked(where: string, what: string, ...nodes: Node[]) {
    if (!nodes.some((n) => later(n[SINCE], this.version))) {
      this.add(
        "unmarked",
        where,
        `${what} is new since ${this.version} and names no later API version (${SINCE}).`,
      );
    }
  }

  compare(oldRaw: unknown, nowRaw: unknown, dir: Direction, where: string): void {
    // A component is compared once per direction, which also ends a cycle (a lazy schema).
    if (isNode(oldRaw) && isNode(nowRaw) && typeof oldRaw.$ref === "string") {
      const key = `${dir}|${oldRaw.$ref}|${String(nowRaw.$ref)}`;
      if (this.compared.has(key)) return;
      this.compared.add(key);
    }
    const o = resolve(this.old, oldRaw);
    const n = resolve(this.now, nowRaw);
    this.types(o, n, dir, where);
    this.enums(o, n, dir, where);
    if (dir === "request") this.bounds(o, n, where);
    this.combinations(o, n, dir, where);
    this.properties(o, n, dir, where);
    if (o.items !== undefined && n.items !== undefined)
      this.compare(o.items, n.items, dir, `${where}[]`);
    if (isNode(o.additionalProperties) && isNode(n.additionalProperties)) {
      this.compare(o.additionalProperties, n.additionalProperties, dir, `${where}{}`);
    }
  }

  private types(o: Node, n: Node, dir: Direction, where: string) {
    const [ot, nt] = [typesOf(o), typesOf(n)];
    if (!ot || !nt) return;
    const [from, to] = dir === "request" ? [ot, nt] : [nt, ot];
    const lost = [...from].filter((t) => !to.has(t));
    if (lost.length) {
      this.add(
        "breaking",
        where,
        dir === "request"
          ? `no longer accepts ${lost.join(", ")}.`
          : `may now answer ${lost.join(", ")}, which it did not before.`,
      );
    }
  }

  private enums(o: Node, n: Node, dir: Direction, where: string) {
    const ov = o.enum === undefined ? undefined : list(o.enum);
    const nv = n.enum === undefined ? undefined : list(n.enum);
    const problem = enumProblem(ov, nv, dir);
    if (problem) this.add("breaking", where, problem);
    if (ov && nv) this.newValues(ov, nv, n, where);
  }

  /** Each value added since the snapshot names the API version it arrived in, `unknown` aside. */
  private newValues(ov: unknown[], nv: unknown[], n: Node, where: string) {
    const since = isNode(n[ENUM_SINCE]) ? n[ENUM_SINCE] : {};
    for (const value of nv.filter((v) => !ov.includes(v) && v !== UNKNOWN)) {
      if (later(since[String(value)], this.version)) continue;
      this.add(
        "unmarked",
        where,
        `The value ${String(value)} is new since ${this.version} and names no later API version (${ENUM_SINCE}).`,
      );
    }
  }

  /** A request accepts no less: no lower maximum, no higher minimum, no new pattern or format. */
  private bounds(o: Node, n: Node, where: string) {
    for (const problem of boundProblems(o, n)) this.add("breaking", where, problem);
  }

  private combinations(o: Node, n: Node, dir: Direction, where: string) {
    for (const k of ["anyOf", "oneOf", "allOf"]) {
      const [ol, nl] = [list(o[k]), list(n[k])];
      if (!ol.length || !nl.length) continue;
      const fewer = nl.length < ol.length;
      const more = nl.length > ol.length;
      if (k !== "allOf" && ((dir === "request" && fewer) || (dir === "response" && more))) {
        this.add(
          "breaking",
          where,
          dir === "request" ? "accepts fewer shapes." : "may answer a shape it did not before.",
        );
      }
      ol.slice(0, nl.length).forEach((s, i) => {
        this.compare(s, nl[i], dir, `${where}<${i}>`);
      });
    }
  }

  private properties(o: Node, n: Node, dir: Direction, where: string) {
    if (!isNode(o.properties) || !isNode(n.properties)) return;
    const [op, np] = [o.properties, n.properties];
    const [oreq, nreq] = [new Set(strings(o.required)), new Set(strings(n.required))];
    for (const name of Object.keys(op)) {
      const at = `${where}.${name}`;
      const problem = fieldProblem(name in np, oreq.has(name), nreq.has(name), dir);
      if (problem) this.add("breaking", at, problem);
      if (name in np) this.compare(op[name], np[name], dir, at);
    }
    for (const name of Object.keys(np).filter((k) => !(k in op))) {
      const at = `${where}.${name}`;
      if (dir === "request" && nreq.has(name)) this.add("breaking", at, "is a new required field.");
      else this.marked(at, "The field", np[name] as Node, resolve(this.now, np[name]));
    }
    if (dir === "request" && o.additionalProperties !== false && n.additionalProperties === false) {
      this.add("breaking", where, "now refuses fields it does not name.");
    }
  }

  operations() {
    const index = (doc: Document) => {
      const out = new Map<string, { path: string; method: string; op: Node }>();
      for (const [path, item] of Object.entries(doc.paths ?? {})) {
        for (const method of METHODS) {
          const op = item[method];
          if (isNode(op))
            out.set(String(op.operationId ?? `${method} ${path}`), { path, method, op });
        }
      }
      return out;
    };
    const [before, after] = [index(this.old), index(this.now)];
    for (const [id, was] of before) {
      const is = after.get(id);
      if (!is) {
        this.add(
          "breaking",
          id,
          `The operation ${id} (${was.method.toUpperCase()} ${was.path}) is removed.`,
        );
        continue;
      }
      if (is.path !== was.path || is.method !== was.method) {
        this.add(
          "breaking",
          id,
          `moved from ${was.method.toUpperCase()} ${was.path} to ${is.method.toUpperCase()} ${is.path}.`,
        );
      }
      this.operation(id, was.op, is.op);
    }
    for (const [id, is] of after)
      if (!before.has(id)) this.marked(id, `The operation ${id}`, is.op);
  }

  private operation(id: string, was: Node, is: Node) {
    this.parameters(id, was, is);
    this.body(id, was, is);
    const success = (op: Node) =>
      Object.keys(isNode(op.responses) ? op.responses : {}).filter((s) => /^2/.test(s));
    const [ws, is2] = [success(was), success(is)];
    for (const status of ws) {
      if (!is2.includes(status)) {
        this.add("breaking", id, `no longer answers ${status} on success (now ${is2.join(", ")}).`);
        continue;
      }
      const schema = (op: Node) => {
        const response = isNode(op.responses) ? op.responses[status] : undefined;
        const content =
          isNode(response) && isNode(response.content)
            ? response.content["application/json"]
            : undefined;
        return isNode(content) ? content.schema : undefined;
      };
      this.compare(schema(was), schema(is), "response", `${id} ${status}`);
    }
  }

  private parameters(id: string, was: Node, is: Node) {
    const params = (doc: Document, op: Node) =>
      new Map(
        list(op.parameters)
          .map((p) => resolve(doc, p))
          .map((p) => [`${p.in} ${p.name}`, p]),
      );
    const [before, after] = [params(this.old, was), params(this.now, is)];
    for (const [key, p] of before) {
      const q = after.get(key);
      if (!q) {
        this.add("breaking", `${id} ${key}`, "is no longer accepted.");
        continue;
      }
      if (p.required !== true && q.required === true)
        this.add("breaking", `${id} ${key}`, "is now required.");
      this.compare(p.schema, q.schema, "request", `${id} ${key}`);
    }
    for (const [key, q] of after) {
      if (before.has(key)) continue;
      if (q.required === true) this.add("breaking", `${id} ${key}`, "is a new required parameter.");
      else this.marked(`${id} ${key}`, "The parameter", q, isNode(q.schema) ? q.schema : {});
    }
  }

  private body(id: string, was: Node, is: Node) {
    const schema = (op: Node) => {
      const body = isNode(op.requestBody) ? op.requestBody : undefined;
      const content = body && isNode(body.content) ? body.content["application/json"] : undefined;
      return { body, schema: isNode(content) ? content.schema : undefined };
    };
    const [o, n] = [schema(was), schema(is)];
    if (o.schema !== undefined && n.schema === undefined) {
      return this.add("breaking", `${id} body`, "is no longer accepted.");
    }
    if (n.body?.required === true && o.body?.required !== true) {
      this.add("breaking", `${id} body`, "is now required.");
    }
    if (o.schema !== undefined) this.compare(o.schema, n.schema, "request", `${id} body`);
  }
}

/** What would break a client written against `snapshot`, which is API version `version`, in `current`. */
export function compareOpenApi(snapshot: unknown, current: unknown, version: string): Finding[] {
  const differ = new Differ(snapshot as Document, current as Document, version);
  differ.operations();
  return differ.findings;
}
