import { contracts, type OperationDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { contractsDocument, OPENAPI_FILE, stableJson } from "./openapi-write.ts";
import { inputShape } from "./router.ts";

type Json = Record<string, unknown>;
type Document = {
  paths: Record<string, Record<string, Json>>;
  components: { schemas: Record<string, Json> };
};
const isJson = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const defOf = (s: z.ZodType) => s._zod.def as unknown as Record<string, unknown>;
const idOf = (s: z.ZodType) => z.globalRegistry.get(s)?.id;

/** The component a reference names, or the node itself. */
const followed = (node: unknown, doc: Document): unknown =>
  isJson(node) && typeof node.$ref === "string"
    ? doc.components.schemas[node.$ref.slice("#/components/schemas/".length)]
    : node;

/** Whether a JSON Schema node takes null, through references, `anyOf`, `oneOf` and `allOf`. */
function admitsNull(node: unknown, doc: Document, seen = new Set<unknown>()): boolean {
  if (!isJson(node) || seen.has(node)) return false;
  seen.add(node);
  if (typeof node.$ref === "string") return admitsNull(followed(node, doc), doc, seen);
  const type = node.type;
  if (type === "null" || (Array.isArray(type) && type.includes("null"))) return true;
  if (Array.isArray(node.enum)) return node.enum.includes(null);
  for (const key of ["anyOf", "oneOf"] as const)
    if (Array.isArray(node[key])) return node[key].some((n) => admitsNull(n, doc, seen));
  if (Array.isArray(node.allOf)) return node.allOf.every((n) => admitsNull(n, doc, seen));
  return type === undefined && node.properties === undefined && node.items === undefined;
}

/** The schema under the wrappers that leave null as they found it. */
function bare(schema: z.ZodType, io: "input" | "output"): z.ZodType {
  let s = schema;
  for (;;) {
    const def = defOf(s);
    if (
      ["optional", "default", "prefault", "readonly", "catch", "nonoptional"].includes(
        String(def.type),
      )
    )
      s = def.innerType as z.ZodType;
    else if (def.type === "pipe" && !idOf(s)) s = (io === "input" ? def.in : def.out) as z.ZodType;
    else if (def.type === "lazy") s = (def.getter as () => z.ZodType)();
    else return s;
  }
}

/** The object node a document writes for an object, past a reference and a nullable or envelope wrapper. */
function objectNode(node: unknown, doc: Document): Json | undefined {
  const n = followed(node, doc);
  if (!isJson(n)) return undefined;
  if (isJson(n.properties)) return n;
  const members = Array.isArray(n.anyOf) ? n.anyOf : Array.isArray(n.allOf) ? n.allOf : [];
  const objects = members.map((m) => objectNode(m, doc)).filter((m) => m !== undefined);
  return objects.length === 1 ? objects[0] : undefined;
}

type Found = Generator<[string, unknown]>;
type Io = "input" | "output";

/**
 * Every place a contract writes a named shape `.nullable()`, by where it sits in the operation,
 * with the document's node there: an object's field and a list's item, read side by side. A named
 * shape is read once, since the document writes it once.
 */
function* nullableFields(doc: Document): Found {
  const seen = new Set<z.ZodType>();
  function* walk(schema: z.ZodType, node: unknown, at: string, io: Io): Found {
    const s = bare(schema, io);
    const def = defOf(s);
    if (def.type === "nullable") {
      const inner = bare(def.innerType as z.ZodType, io);
      if (idOf(inner)) yield [at, node];
      yield* walk(inner, node, at, io);
    } else if (!seen.has(s)) {
      if (idOf(s)) seen.add(s);
      yield* within(s, node, at, io);
    }
  }
  function* within(s: z.ZodType, node: unknown, at: string, io: Io): Found {
    if (s instanceof z.ZodObject) {
      const properties = objectNode(node, doc)?.properties as Json | undefined;
      for (const [key, field] of Object.entries(s.shape as Record<string, z.ZodType>))
        yield* walk(field, properties?.[key], `${at}.${key}`, io);
    } else if (s instanceof z.ZodArray) {
      const n = followed(node, doc);
      const list = isJson(n) && n.items ? n : objectNode(n, doc);
      yield* walk(s.element as z.ZodType, list?.items, `${at}[]`, io);
    }
  }
  const written = new Map(
    Object.values(doc.paths)
      .flatMap((p) => Object.values(p))
      .map((o) => [o.operationId, o]),
  );
  for (const op of contracts as readonly OperationDefinition[]) {
    const operation = written.get(op.name);
    if (!operation) continue;
    for (const [key, field] of Object.entries(inputShape(op)))
      yield* walk(field, requestNode(operation, key, doc), `${op.name} ${key}`, "input");
    yield* walk(op.output, resultNode(operation, op.status ?? 200), `${op.name} answers`, "output");
  }
}

/** The document's node for one input field: its parameter's schema, or its body's property. */
function requestNode(operation: Json, key: string, doc: Document): unknown {
  const parameters = (operation.parameters ?? []) as { name: string; schema: unknown }[];
  const parameter = parameters.find((p) => p.name === key);
  if (parameter) return parameter.schema;
  const content = (operation.requestBody as Json | undefined)?.content as Json | undefined;
  const body = objectNode((content?.["application/json"] as Json | undefined)?.schema, doc);
  return (body?.properties as Json | undefined)?.[key];
}

/** The document's node for an operation's result, inside the envelope and beside a Draft. */
function resultNode(operation: Json, status: number): unknown {
  const success = (operation.responses as Json)[String(status)] as Json;
  const answer = ((success.content as Json)["application/json"] as Json).schema as Json;
  const result = Array.isArray(answer.anyOf) ? (answer.anyOf[0] as Json) : answer;
  return (result.allOf as unknown[])[0];
}

/** The contracts' OpenAPI document is the committed one, so every contract change is reviewed as a diff. */
describe("OpenAPI snapshot", () => {
  it("matches apps/api/openapi.json", async () => {
    await expect(
      stableJson(contractsDocument()),
      "The OpenAPI document differs from apps/api/openapi.json. Run `pnpm --filter @ofrecord/api openapi:write` and review the diff.",
    ).toMatchFileSnapshot(OPENAPI_FILE);
  });

  // A status a handler answers that no permission names is documented by the contract's own
  // sentence (clarity review, minor 10): get-export refuses another's export with 403.
  it("documents the 403 a contract's handler answers beyond its permissions", () => {
    const paths = (contractsDocument() as { paths: unknown }).paths as Record<
      string,
      Record<string, { responses: Record<string, { description?: string }> }>
    >;
    expect(paths["/api/v1/exports/{export_id}"]?.get?.responses["403"]?.description).toBe(
      "The export is in the organization but is neither a list export the caller asked for nor read with org.audit.read.",
    );
  });

  // A contract's rule between two fields is in the schema a client reads, not only in its refusal
  // (quality web-13c): an edit to a permission rule names the version it was made from.
  it("requires base_version with rule_id in save-permission-rule's request body", () => {
    const paths = (contractsDocument() as { paths: unknown }).paths as Record<
      string,
      Record<string, { requestBody: { content: Record<string, { schema: Json }> } }>
    >;
    const body = paths["/api/v1/permission-rules"]?.post?.requestBody.content["application/json"];
    expect(body?.schema.dependentRequired).toEqual({ rule_id: ["base_version"] });
  });

  it("resolves every reference it makes", () => {
    const doc = contractsDocument();
    const refs = new Set<string>();
    JSON.stringify(doc, (key, value) => {
      if (key === "$ref") refs.add(value);
      return value;
    });
    const dangling = [...refs].filter(
      (ref) =>
        ref
          .slice(2)
          .split("/")
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], doc) ===
        undefined,
    );
    expect(dangling).toEqual([]);
  });

  // A nullable field that refers to a component must admit null: `allOf` asks a value to meet the
  // component too, which null never does, so a generated client would type the field as never null.
  it("lets every nullable reference hold null", () => {
    const pairs: string[] = [];
    JSON.stringify(contractsDocument(), (key, value) => {
      const all = (value as { allOf?: unknown[] } | null)?.allOf;
      const nullable = (n: unknown) => {
        const type = (n as { type?: unknown } | null)?.type;
        return type === "null" || (Array.isArray(type) && type.includes("null"));
      };
      if (Array.isArray(all) && all.some(nullable)) pairs.push(`${key}: ${JSON.stringify(value)}`);
      return value;
    });
    expect(pairs).toEqual([]);
  });

  // A contract field `.nullable()` over a named shape admits null where the document writes it,
  // a bare reference included (`set-view-preference`'s `filter`), and every other reference to it
  // admits null only if the named shape does: a component never takes a null its own shape refuses.
  it("lets a field take null exactly where its contract does", () => {
    const doc = contractsDocument() as Document;
    const fields = [...nullableFields(doc)];
    // The walk reads objects and lists only; today all 37 such fields sit there (diff review 4).
    expect(fields.length).toBeGreaterThanOrEqual(37);
    const unadmitted = fields.filter(([, node]) => !admitsNull(node, doc));
    expect.soft(unadmitted.map(([at]) => at)).toEqual([]);
    const registry = (z.globalRegistry as unknown as { _idmap: Map<string, z.ZodType> })._idmap;
    const loosened = Object.entries(doc.components.schemas)
      .filter(([id, node]) => admitsNull(node, doc) && !registry.get(id)?.safeParse(null).success)
      .map(([id]) => id);
    expect(loosened).toEqual([]);
  });

  // A pattern is the runtime's regex, which a client reads without flags (quality api A-3): a link
  // takes http, https and mailto in any case, as URI schemes are (RFC 3986, 3.1), and no script.
  it("writes the link pattern a client can test a link by", () => {
    const patterns = new Set<string>();
    JSON.stringify(contractsDocument(), (key, value) => {
      // A page link's href, not a path inside the app (`^\/projects\/…`).
      const pattern = key === "href" ? value?.pattern : undefined;
      if (typeof pattern === "string" && !pattern.startsWith("^\\/")) patterns.add(pattern);
      return value;
    });
    expect(patterns.size).toBe(1);
    const [link] = [...patterns];
    for (const url of ["https://example.com", "HTTP://example.com", "mailto:a@example.com"])
      expect(new RegExp(String(link), "u").test(url), url).toBe(true);
    expect(new RegExp(String(link), "u").test("javascript:alert(1)")).toBe(false);
  });

  /** ADR 0017, section 8: a write answers with its result or a Draft, from the first API version. */
  it("lets every write answer with a Draft, and no read", () => {
    const doc = contractsDocument() as {
      paths: Record<
        string,
        Record<
          string,
          { operationId: string; "x-ofrecord-kind": string; responses: Record<string, unknown> }
        >
      >;
    };
    const ops = Object.values(doc.paths).flatMap((p) => Object.values(p));
    const drafted = (op: (typeof ops)[number]) =>
      JSON.stringify(op.responses["202"] ?? null).includes("Drafted") ||
      JSON.stringify(op.responses["202"] ?? null).includes('"draft"');
    const writes = ops.filter((op) => op["x-ofrecord-kind"] !== "read");
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.filter((op) => !drafted(op)).map((op) => op.operationId)).toEqual([]);
    expect(
      ops
        .filter((op) => op["x-ofrecord-kind"] === "read" && drafted(op))
        .map((op) => op.operationId),
    ).toEqual([]);
  });
});
