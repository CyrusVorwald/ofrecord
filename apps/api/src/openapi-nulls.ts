/**
 * A nullable field that refers to a component, as the document says it (OpenAPI 3.1 is JSON Schema
 * 2020-12): `anyOf: [<the reference>, { type: "null" }]`. The generator (zod-to-openapi 9,
 * `generateSimpleSchema`) writes one whose nullable wrapper changes the component's `type` as
 * `allOf: [<the reference>, { type: [<type>, "null"] }]`, and `allOf` asks null to meet the
 * component too, which it never does: a validator refuses a null the server sends and a generated
 * client types the field as never null. Each such `allOf` is read again here, whatever field it
 * is, and `openapi-snapshot.test.ts` holds that none is left.
 */
type Json = unknown;
type Node = Record<string, Json>;

const isNode = (v: Json): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);

const allowsNull = (n: Json) =>
  isNode(n) && (n.type === "null" || (Array.isArray(n.type) && n.type.includes("null")));

/** A member less its null type; one left saying only its type beside a reference says nothing. */
function withoutNull(member: Json, beside: readonly Json[]): Node | null {
  if (!isNode(member) || !allowsNull(member)) return member as Node;
  const types = Array.isArray(member.type) ? member.type.filter((t) => t !== "null") : [];
  const { type: _, ...rest } = member;
  const referenced = beside.some((m) => isNode(m) && typeof m.$ref === "string");
  if (Object.keys(rest).length === 0 && (referenced || types.length === 0)) return null;
  return types.length ? { ...rest, type: types.length === 1 ? types[0] : types } : rest;
}

function readAgain(node: Node): Node {
  const all = node.allOf;
  if (!Array.isArray(all) || !all.some(allowsNull)) return node;
  if ("anyOf" in node) throw new Error("A nullable allOf already beside an anyOf.");
  const { allOf: _, ...rest } = node;
  const members = all.flatMap((m) => withoutNull(m, all) ?? []);
  const value = members.length === 1 ? (members[0] as Node) : { allOf: members };
  return { ...rest, anyOf: [value, { type: "null" }] };
}

/** The document with every nullable reference written as `anyOf`; the input is not changed. */
export function nullableReferences<D>(doc: D): D {
  const visit = (node: Json): Json => {
    if (Array.isArray(node)) return node.map(visit);
    if (!isNode(node)) return node;
    return readAgain(Object.fromEntries(Object.entries(node).map(([k, v]) => [k, visit(v)])));
  };
  return visit(doc) as D;
}
