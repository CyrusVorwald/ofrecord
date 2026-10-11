import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { compareOpenApi, type Finding } from "./openapi-diff.ts";

const V = "2026-10-11";
const LATER = "2027-03-31";

type Schema = Record<string, unknown>;
/** A document of one operation, `decide`, with this request body and this response. */
const doc = (
  body: Schema,
  response: Schema,
  extra: { status?: string; params?: Schema[]; components?: Schema; op?: Schema } = {},
) => ({
  paths: {
    "/decide": {
      post: {
        operationId: "decide",
        ...(extra.params ? { parameters: extra.params } : {}),
        requestBody: { required: true, content: { "application/json": { schema: body } } },
        responses: {
          [extra.status ?? "200"]: { content: { "application/json": { schema: response } } },
        },
        ...extra.op,
      },
    },
  },
  components: { schemas: extra.components ?? {} },
});

const object = (properties: Schema, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const body = object({ outcome: { type: "string" }, on_behalf_of: { type: "string" } }, ["outcome"]);
const output = object(
  {
    status: { type: "string", enum: ["open", "satisfied", "unknown"] },
    note: { type: "string" },
  },
  ["status", "note"],
);
const base = doc(body, output);

const findings = (now: unknown): Finding[] => compareOpenApi(base, now, V);
const messages = (now: unknown) => findings(now).map((f) => `${f.kind} ${f.where}: ${f.message}`);

describe("compareOpenApi", () => {
  it("finds nothing between a document and itself", () => {
    assert.deepEqual(findings(structuredClone(base)), []);
  });

  it("refuses a removed operation and a changed success status", () => {
    assert.deepEqual(messages({ paths: {} }), [
      "breaking decide: The operation decide (POST /decide) is removed.",
    ]);
    assert.match(messages(doc(body, output, { status: "201" }))[0] ?? "", /no longer answers 200/);
  });

  it("refuses an input field removed, newly required, or narrowed", () => {
    const removed = object({ outcome: { type: "string" } }, ["outcome"]);
    assert.deepEqual(messages(doc(removed, output)), [
      "breaking decide body.on_behalf_of: is no longer accepted.",
    ]);
    const required = object(body.properties, ["outcome", "on_behalf_of"]);
    assert.deepEqual(messages(doc(required, output)), [
      "breaking decide body.on_behalf_of: is now required.",
    ]);
    const narrowed = object(
      { outcome: { type: "string", maxLength: 10 }, on_behalf_of: { type: "integer" } },
      ["outcome"],
    );
    assert.deepEqual(messages(doc(narrowed, output)), [
      "breaking decide body.outcome: maxLength tightened to 10.",
      "breaking decide body.on_behalf_of: no longer accepts string.",
    ]);
    const enumNow = object(
      { outcome: { type: "string", enum: ["Approve"] }, on_behalf_of: { type: "string" } },
      ["outcome"],
    );
    assert.deepEqual(messages(doc(enumNow, output)), [
      "breaking decide body.outcome: now takes only listed values.",
    ]);
  });

  it("refuses an output field removed, newly optional, or widened", () => {
    const removed = object({ status: output.properties.status }, ["status"]);
    assert.deepEqual(messages(doc(body, removed)), [
      "breaking decide 200.note: is no longer answered.",
    ]);
    const optional = object(output.properties, ["status"]);
    assert.deepEqual(messages(doc(body, optional)), [
      "breaking decide 200.note: may now be absent.",
    ]);
    const nullable = object(
      { status: output.properties.status, note: { type: ["string", "null"] } },
      ["status", "note"],
    );
    assert.deepEqual(messages(doc(body, nullable)), [
      "breaking decide 200.note: may now answer null, which it did not before.",
    ]);
  });

  it("asks an addition to name a later API version", () => {
    const added = object({ ...body.properties, condition_text: { type: "string" } }, ["outcome"]);
    assert.deepEqual(messages(doc(added, output)), [
      `unmarked decide body.condition_text: The field is new since ${V} and names no later API version (x-ofrecord-since).`,
    ]);
    const marked = object(
      { ...body.properties, condition_text: { type: "string", "x-ofrecord-since": LATER } },
      ["outcome"],
    );
    assert.deepEqual(messages(doc(marked, output)), []);
    const newRequired = object({ ...body.properties, reason: { type: "string" } }, [
      "outcome",
      "reason",
    ]);
    assert.deepEqual(messages(doc(newRequired, output)), [
      "breaking decide body.reason: is a new required field.",
    ]);
  });

  it("asks a new enum value to name a later API version, and never counts unknown", () => {
    const status = { type: "string", enum: ["open", "satisfied", "waived", "unknown"] };
    const out = object({ ...output.properties, status }, ["status", "note"]);
    assert.deepEqual(messages(doc(body, out)), [
      `unmarked decide 200.status: The value waived is new since ${V} and names no later API version (x-ofrecord-enum-since).`,
    ]);
    const marked = object(
      { ...output.properties, status: { ...status, "x-ofrecord-enum-since": { waived: LATER } } },
      ["status", "note"],
    );
    assert.deepEqual(messages(doc(body, marked)), []);
  });

  it("asks a new operation and a new parameter to name a later API version", () => {
    const now = structuredClone(base) as ReturnType<typeof doc>;
    (now.paths as Record<string, unknown>)["/meta"] = {
      get: { operationId: "get-meta", responses: {} },
    };
    assert.deepEqual(messages(now), [
      `unmarked get-meta: The operation get-meta is new since ${V} and names no later API version (x-ofrecord-since).`,
    ]);
    const param = { in: "query", name: "as_of", schema: { type: "string" } };
    assert.equal(findings(doc(body, output, { params: [param] }))[0]?.kind, "unmarked");
    assert.equal(
      findings(doc(body, output, { params: [{ ...param, required: true }] }))[0]?.kind,
      "breaking",
    );
  });

  it("follows references and survives a cycle", () => {
    const tree = {
      type: "object",
      properties: { all: { type: "array", items: { $ref: "#/components/schemas/Tree" } } },
    };
    const before = doc({ $ref: "#/components/schemas/Tree" }, output, {
      components: { Tree: tree },
    });
    const after = doc({ $ref: "#/components/schemas/Tree" }, output, {
      components: { Tree: { ...tree, properties: {} } },
    });
    assert.deepEqual(
      compareOpenApi(before, after, V).map((f) => f.where),
      ["decide body.all"],
    );
  });
});

describe("the committed snapshot", () => {
  const snapshot = JSON.parse(readFileSync(`apps/api/openapi/${V}.json`, "utf8")) as {
    paths: Record<string, Record<string, unknown>>;
  };

  it("matches the committed document", () => {
    const current = JSON.parse(readFileSync("apps/api/openapi.json", "utf8"));
    assert.deepEqual(compareOpenApi(snapshot, current, V), []);
  });

  it("fails when an operation is taken away", () => {
    const current = structuredClone(snapshot);
    delete current.paths["/api/v1/meta"];
    assert.deepEqual(
      compareOpenApi(snapshot, current, V).map((f) => f.where),
      ["get-meta"],
    );
  });
});
