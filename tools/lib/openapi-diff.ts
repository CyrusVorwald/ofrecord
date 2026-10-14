/**
 * OfRecord's own half of the API check of ADR 0015 (section 11), beside oasdiff's breaking-change
 * rules (tools/lib/oasdiff.ts): every addition since an API version's snapshot names the API version
 * it arrives in, later than the snapshot's (`x-ofrecord-since`, or `x-ofrecord-enum-since` for an
 * enum value), so `get-meta` and a pinned client can tell what a version has. An operation, a
 * parameter, a field of a request or a response, and an enum value are each additions; oasdiff has
 * no rule for this.
 */
type Node = Record<string, unknown>;
interface Document {
  paths?: Record<string, Record<string, Node>>;
  components?: { schemas?: Record<string, Node>; parameters?: Record<string, Node> };
}

export interface Finding {
  kind: "unmarked";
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

const later = (marked: unknown, than: string) => typeof marked === "string" && marked > than;

class Additions {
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

  /** An addition that must name the API version it arrives in. */
  private marked(where: string, what: string, ...nodes: Node[]) {
    if (nodes.some((n) => later(n[SINCE], this.version))) return;
    this.findings.push({
      kind: "unmarked",
      where,
      message: `${what} is new since ${this.version} and names no later API version (${SINCE}).`,
    });
  }

  compare(oldRaw: unknown, nowRaw: unknown, where: string): void {
    // A component is compared once, which also ends a cycle (a lazy schema).
    if (isNode(oldRaw) && isNode(nowRaw) && typeof oldRaw.$ref === "string") {
      const key = `${oldRaw.$ref}|${String(nowRaw.$ref)}`;
      if (this.compared.has(key)) return;
      this.compared.add(key);
    }
    const o = resolve(this.old, oldRaw);
    const n = resolve(this.now, nowRaw);
    this.enums(o, n, where);
    for (const k of ["anyOf", "oneOf", "allOf"]) {
      list(o[k]).forEach((s, i) => {
        if (i < list(n[k]).length) this.compare(s, list(n[k])[i], `${where}<${i}>`);
      });
    }
    this.properties(o, n, where);
    if (o.items !== undefined && n.items !== undefined)
      this.compare(o.items, n.items, `${where}[]`);
    if (isNode(o.additionalProperties) && isNode(n.additionalProperties)) {
      this.compare(o.additionalProperties, n.additionalProperties, `${where}{}`);
    }
  }

  /** Each value added since the snapshot names the API version it arrived in, `unknown` aside. */
  private enums(o: Node, n: Node, where: string) {
    if (o.enum === undefined || n.enum === undefined) return;
    const [ov, nv] = [list(o.enum), list(n.enum)];
    const since = isNode(n[ENUM_SINCE]) ? n[ENUM_SINCE] : {};
    for (const value of nv.filter((v) => !ov.includes(v) && v !== UNKNOWN)) {
      if (later(since[String(value)], this.version)) continue;
      this.findings.push({
        kind: "unmarked",
        where,
        message: `The value ${String(value)} is new since ${this.version} and names no later API version (${ENUM_SINCE}).`,
      });
    }
  }

  private properties(o: Node, n: Node, where: string) {
    if (!isNode(o.properties) || !isNode(n.properties)) return;
    const [op, np] = [o.properties, n.properties];
    for (const name of Object.keys(op)) {
      if (name in np) this.compare(op[name], np[name], `${where}.${name}`);
    }
    for (const name of Object.keys(np).filter((k) => !(k in op))) {
      this.marked(`${where}.${name}`, "The field", np[name] as Node, resolve(this.now, np[name]));
    }
  }

  operations() {
    const index = (doc: Document) => {
      const out = new Map<string, Node>();
      for (const [path, item] of Object.entries(doc.paths ?? {})) {
        for (const method of METHODS) {
          const op = item[method];
          if (isNode(op)) out.set(String(op.operationId ?? `${method} ${path}`), op);
        }
      }
      return out;
    };
    const [before, after] = [index(this.old), index(this.now)];
    for (const [id, is] of after) {
      const was = before.get(id);
      if (was) this.operation(id, was, is);
      else this.marked(id, `The operation ${id}`, is);
    }
  }

  private operation(id: string, was: Node, is: Node) {
    this.parameters(id, was, is);
    const body = (op: Node) => {
      const b = isNode(op.requestBody) ? op.requestBody : undefined;
      const content = b && isNode(b.content) ? b.content["application/json"] : undefined;
      return isNode(content) ? content.schema : undefined;
    };
    if (body(was) !== undefined && body(is) !== undefined)
      this.compare(body(was), body(is), `${id} body`);
    const response = (op: Node, status: string) => {
      const r = isNode(op.responses) ? op.responses[status] : undefined;
      const content = isNode(r) && isNode(r.content) ? r.content["application/json"] : undefined;
      return isNode(content) ? content.schema : undefined;
    };
    for (const status of Object.keys(isNode(was.responses) ? was.responses : {})) {
      if (!/^2/.test(status)) continue;
      const [o, n] = [response(was, status), response(is, status)];
      if (o !== undefined && n !== undefined) this.compare(o, n, `${id} ${status}`);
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
    for (const [key, q] of after) {
      const p = before.get(key);
      if (p) this.compare(p.schema, q.schema, `${id} ${key}`);
      else this.marked(`${id} ${key}`, "The parameter", q, isNode(q.schema) ? q.schema : {});
    }
  }
}

/** The additions in `current` since `snapshot`, API version `version`, that name no later one. */
export function unmarkedAdditions(snapshot: unknown, current: unknown, version: string): Finding[] {
  const additions = new Additions(snapshot as Document, current as Document, version);
  additions.operations();
  return additions.findings;
}
