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
  /**
   * An addition naming no later API version, a value added to a response enum not open, or a field
   * the snapshot holds that now names a later API version, which would read it as new.
   */
  kind: "unmarked" | "closed-enum" | "redated";
  /** The operation, and the field's path within it. */
  where: string;
  message: string;
}

const METHODS = ["get", "post", "put", "patch", "delete"];
const SINCE = "x-ofrecord-since";
const ENUM_SINCE = "x-ofrecord-enum-since";
const UNKNOWN = "unknown";
/** The mark of an open response enum (apps/api/src/open-enums.ts). */
const OPEN_ENUM = "x-ofrecord-open-enum";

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
  /** `since`: additions must name a later API version; `closed`: a response enum must not widen shut. */
  private readonly rule: "since" | "closed";

  constructor(old: Document, now: Document, version: string, rule: "since" | "closed" = "since") {
    this.old = old;
    this.now = now;
    this.version = version;
    this.rule = rule;
  }

  /** An addition that must name the API version it arrives in. */
  private marked(where: string, what: string, ...nodes: Node[]) {
    if (this.rule === "closed") return;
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
    if (this.rule === "closed") {
      if (n[OPEN_ENUM] === true) return;
      for (const value of nv.filter((v) => !ov.includes(v))) {
        this.findings.push({
          kind: "closed-enum",
          where,
          message: `The value ${String(value)} was added to an enum that is not open (${OPEN_ENUM}), which a client of ${this.version} may not handle.`,
        });
      }
      return;
    }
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
      if (!(name in np)) continue;
      this.redated(op[name], np[name], `${where}.${name}`);
      this.compare(op[name], np[name], `${where}.${name}`);
    }
    for (const name of Object.keys(np).filter((k) => !(k in op))) {
      this.marked(`${where}.${name}`, "The field", np[name] as Node, resolve(this.now, np[name]));
    }
  }

  /** A field the snapshot holds may not take a later API version's mark: it is not new. */
  private redated(was: unknown, is: unknown, where: string) {
    if (this.rule === "closed" || !isNode(was) || !isNode(is)) return;
    if (!later(is[SINCE], this.version) || later(was[SINCE], this.version)) return;
    this.findings.push({
      kind: "redated",
      where,
      message: `The field is in ${this.version}, but now names a later API version (${SINCE}).`,
    });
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
    if (this.rule === "closed") return this.responses(id, was, is, () => true);
    this.parameters(id, was, is);
    const body = (op: Node) => {
      const b = isNode(op.requestBody) ? op.requestBody : undefined;
      const content = b && isNode(b.content) ? b.content["application/json"] : undefined;
      return isNode(content) ? content.schema : undefined;
    };
    if (body(was) !== undefined && body(is) !== undefined)
      this.compare(body(was), body(is), `${id} body`);
    this.responses(id, was, is, (status) => /^2/.test(status));
  }

  /** The answers of `statuses` compared: a success's for markings, every one's for closed enums. */
  private responses(id: string, was: Node, is: Node, statuses: (status: string) => boolean) {
    // A shared answer is a `$ref` to `components.responses`, followed in its own document.
    const response = (doc: Document, op: Node, status: string) => {
      const r = resolve(doc, isNode(op.responses) ? op.responses[status] : undefined);
      const content = isNode(r.content) ? r.content["application/json"] : undefined;
      return isNode(content) ? content.schema : undefined;
    };
    for (const status of Object.keys(isNode(was.responses) ? was.responses : {})) {
      if (!statuses(status)) continue;
      const [o, n] = [response(this.old, was, status), response(this.now, is, status)];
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

/**
 * The values `current` added since `snapshot` to a response enum, any status, that is not open:
 * the one enum addition that breaks a client (oasdiff.ts lowers its own rule to leave it here).
 */
export function closedEnumWidenings(
  snapshot: unknown,
  current: unknown,
  version: string,
): Finding[] {
  const widenings = new Additions(snapshot as Document, current as Document, version, "closed");
  widenings.operations();
  return widenings.findings;
}

/** The additions in `current` since `snapshot`, API version `version`, that name no later one. */
export function unmarkedAdditions(snapshot: unknown, current: unknown, version: string): Finding[] {
  const additions = new Additions(snapshot as Document, current as Document, version);
  additions.operations();
  return additions.findings;
}

/**
 * The snapshot with each of its open response enums (`x-ofrecord-open-enum`) widened to the values
 * the current document gives the enum at the same place, where it only gained values: a value added
 * to an open enum is an addition (ADR 0015, section 7), and oasdiff, which reads no such mark, would
 * otherwise take a `oneOf` branch whose enum gained one for a branch added. Comparing the widened
 * snapshot leaves oasdiff every other rule; `closedEnumWidenings` still judges the closed enums.
 */
export function withOpenEnumsWidened<T>(snapshot: T, current: unknown): T {
  const widen = (old: unknown, now: unknown): unknown => {
    if (Array.isArray(old)) return old.map((v, i) => (Array.isArray(now) ? widen(v, now[i]) : v));
    if (!isNode(old)) return old;
    const out: Node = {};
    for (const [key, value] of Object.entries(old))
      out[key] = isNode(now) && key in now ? widen(value, now[key]) : value;
    const [ov, nv] = [list(old.enum), isNode(now) ? list(now.enum) : []];
    if (old[OPEN_ENUM] === true && nv.length > ov.length && ov.every((v) => nv.includes(v)))
      out.enum = nv;
    return out;
  };
  return widen(snapshot, current) as T;
}

/**
 * The current document as a client of API version `version` reads it: each optional property that
 * names a later API version (`x-ofrecord-since`) and that `snapshot` does not hold at the same
 * place left out, wherever it sits. oasdiff reads no such mark, so an optional field added inside a
 * branch of a `oneOf`, as a Requirement's inside a case history's changes, would otherwise read as
 * a branch added; `unmarkedAdditions` still judges that every addition names its version. A field
 * the snapshot holds stays whatever its mark, so a change to it still reaches oasdiff, and
 * `unmarkedAdditions` refuses its re-dating; a required property stays, so a field a request newly
 * needs is still a break.
 */
export function withLaterFieldsOmitted<T>(snapshot: unknown, current: T, version: string): T {
  /** A node's properties, less each optional one a later version added that `was` does not hold. */
  const properties = (was: Node, node: Node, value: Node): Node => {
    const held = isNode(was.properties) ? was.properties : {};
    const required = new Set(list(node.required));
    const keeps = ([name, p]: [string, unknown]) =>
      name in held || required.has(name) || !(isNode(p) && later(p[SINCE], version));
    return Object.fromEntries(
      Object.entries(value)
        .filter(keeps)
        .map(([name, p]) => [name, omit(held[name], p)]),
    );
  };
  const omit = (was: unknown, node: unknown): unknown => {
    if (Array.isArray(node))
      return node.map((v, i) => omit(Array.isArray(was) ? was[i] : undefined, v));
    if (!isNode(node)) return node;
    const old = isNode(was) ? was : {};
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [
        key,
        key === "properties" && isNode(value)
          ? properties(old, node, value)
          : omit(old[key], value),
      ]),
    );
  };
  return omit(snapshot, current) as T;
}

/** A change module as the check reads it: its date and the operations whose answers it converts. */
export interface DeclaredChange {
  date: string;
  title: string;
  operations: readonly string[];
}

/**
 * The breaks against the snapshot of `version` that a change module dated after it declares
 * (ADR 0015, section 2): an error on an operation the module converts back for that version is
 * absorbed, said as a warning naming the module, since a caller pinned to it is served the old
 * shape. Every other change keeps its level.
 */
export function absorbedByModules<C extends { level: string; operation: string; text: string }>(
  changes: readonly C[],
  version: string,
  modules: readonly DeclaredChange[],
): C[] {
  return changes.map((c) => {
    const module = modules.find((m) => m.date > version && m.operations.includes(c.operation));
    return c.level === "error" && module
      ? {
          ...c,
          level: "warning",
          text: `${c.text} (absorbed by the change module "${module.title}", ${module.date})`,
        }
      : c;
  });
}
