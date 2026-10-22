import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  absorbedByModules,
  closedEnumWidenings,
  type Finding,
  unmarkedAdditions,
  withLaterFieldsOmitted,
  withOpenEnumsWidened,
} from "./openapi-diff.ts";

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

const findings = (now: unknown): Finding[] => unmarkedAdditions(base, now, V);
const messages = (now: unknown) => findings(now).map((f) => `${f.kind} ${f.where}: ${f.message}`);

describe("unmarkedAdditions", () => {
  it("finds nothing between a document and itself, nor in what was taken away (oasdiff's part)", () => {
    assert.deepEqual(findings(structuredClone(base)), []);
    assert.deepEqual(findings({ paths: {} }), []);
  });

  it("asks an added field to name a later API version, in a request and a response", () => {
    const added = object({ ...body.properties, condition_text: { type: "string" } }, ["outcome"]);
    assert.deepEqual(messages(doc(added, output)), [
      `unmarked decide body.condition_text: The field is new since ${V} and names no later API version (x-ofrecord-since).`,
    ]);
    const marked = object(
      { ...body.properties, condition_text: { type: "string", "x-ofrecord-since": LATER } },
      ["outcome"],
    );
    assert.deepEqual(messages(doc(marked, output)), []);
    const answered = object({ ...output.properties, extra: { type: "string" } }, ["status"]);
    assert.deepEqual(
      findings(doc(body, answered)).map((f) => f.where),
      ["decide 200.extra"],
    );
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
  });

  it("follows references into combinations and survives a cycle", () => {
    const tree = {
      type: "object",
      properties: { all: { type: "array", items: { $ref: "#/components/schemas/Tree" } } },
    };
    const before = doc({ anyOf: [{ $ref: "#/components/schemas/Tree" }] }, output, {
      components: { Tree: tree },
    });
    const after = doc({ anyOf: [{ $ref: "#/components/schemas/Tree" }] }, output, {
      components: {
        Tree: { ...tree, properties: { ...tree.properties, leaf: { type: "string" } } },
      },
    });
    assert.deepEqual(
      unmarkedAdditions(before, after, V).map((f) => f.where),
      ["decide body<0>.leaf"],
    );
  });
});

// ADR 0015, section 7: a response enum is open, so a value added to it is an addition; one added to
// an enum that stayed closed breaks a client, in any answer, an error's too.
describe("closedEnumWidenings", () => {
  const withStatus = (values: string[], open: boolean, status = "200") =>
    doc(
      body,
      object(
        {
          ...output.properties,
          status: {
            type: "string",
            enum: values,
            ...(open ? { "x-ofrecord-open-enum": true } : {}),
          },
        },
        ["status", "note"],
      ),
      { status },
    );
  const widened = (before: unknown, after: unknown) =>
    closedEnumWidenings(before, after, V).map((f) => `${f.kind} ${f.where}`);

  it("lets an open response enum grow", () => {
    const was = withStatus(["open", "satisfied", "unknown"], true);
    assert.deepEqual(
      widened(was, withStatus(["open", "satisfied", "waived", "unknown"], true)),
      [],
    );
  });

  it("fails a value added to a closed response enum, in a success or an error", () => {
    for (const status of ["200", "404"]) {
      const was = withStatus(["open", "satisfied"], false, status);
      assert.deepEqual(widened(was, withStatus(["open", "satisfied", "waived"], false, status)), [
        `closed-enum decide ${status}.status`,
      ]);
    }
  });

  it("leaves a request enum and a removed value to oasdiff", () => {
    const request = (values: string[]) =>
      doc(object({ outcome: { type: "string", enum: values } }, ["outcome"]), output);
    assert.deepEqual(widened(request(["a"]), request(["a", "b"])), []);
    const was = withStatus(["open", "satisfied"], false);
    assert.deepEqual(widened(was, withStatus(["open"], false)), []);
  });
});

describe("the committed snapshot", () => {
  it("has every addition since it marked", () => {
    const snapshot = JSON.parse(readFileSync(`apps/api/openapi/${V}.json`, "utf8"));
    const current = JSON.parse(readFileSync("apps/api/openapi.json", "utf8"));
    assert.deepEqual(unmarkedAdditions(snapshot, current, V), []);
  });
});

describe("a snapshot's open enums, widened to the current document's", () => {
  const kind = (values: string[], open = true) => ({
    type: "string",
    enum: [...values, "unknown"],
    ...(open ? { "x-ofrecord-open-enum": true } : {}),
  });
  const row = (values: string[], open = true) => ({
    oneOf: [object({ model: { enum: ["inbox"] }, kind: kind(values, open) })],
  });

  it("takes the current values of an open enum that only gained some, inside a oneOf too", () => {
    const widened = withOpenEnumsWidened(
      doc(body, row(["assigned"])),
      doc(body, row(["assigned", "no_one_able"])),
    );
    assert.deepEqual(widened, doc(body, row(["assigned", "no_one_able"])));
  });

  it("leaves a closed enum, and one that lost a value, as the snapshot has them", () => {
    const closed = doc(body, row(["assigned"], false));
    assert.deepEqual(
      withOpenEnumsWidened(closed, doc(body, row(["assigned", "x"], false))),
      closed,
    );
    const lost = doc(body, row(["assigned", "returned"]));
    assert.deepEqual(withOpenEnumsWidened(lost, doc(body, row(["assigned", "x"]))), lost);
  });
});

describe("the current document as an earlier API version reads it", () => {
  const branch = (extra: Schema) => ({
    oneOf: [object({ kind: { enum: ["added"] }, flag: { type: "boolean" }, ...extra })],
  });
  const snapshot = doc(body, branch({}));

  it("leaves out an optional field a later version added, inside a oneOf too", () => {
    const now = doc(body, branch({ code: { type: "boolean", "x-ofrecord-since": LATER } }));
    assert.deepEqual(withLaterFieldsOmitted(snapshot, now, V), snapshot);
    // As the later version reads it, the field stays.
    assert.deepEqual(withLaterFieldsOmitted(snapshot, now, LATER), now);
  });

  it("keeps a required field, so a request that newly needs one still breaks", () => {
    const needs = doc(
      object({ code: { type: "string", "x-ofrecord-since": LATER } }, ["code"]),
      branch({}),
    );
    assert.deepEqual(withLaterFieldsOmitted(snapshot, needs, V), needs);
  });

  it("keeps a field the snapshot holds when it is re-dated, and refuses the re-dating", () => {
    const held = doc(body, branch({ code: { type: "boolean" } }));
    const redated = doc(body, branch({ code: { type: "string", "x-ofrecord-since": LATER } }));
    assert.deepEqual(withLaterFieldsOmitted(held, redated, V), redated);
    assert.deepEqual(
      unmarkedAdditions(held, redated, V).map((f) => f.kind),
      ["redated"],
    );
  });
});

describe("absorbedByModules", () => {
  const module = { date: "2026-10-21", title: "One group", operations: ["list-inbox"] };
  const error = { level: "error", id: "x", operation: "list-inbox", text: "changed" };
  it("absorbs a break on an operation a later module converts back, as a warning naming it", () => {
    const [c] = absorbedByModules([error], "2026-10-11", [module]);
    assert.equal(c?.level, "warning");
    assert.match(c?.text ?? "", /One group/);
  });
  it("keeps a break on another operation, or against the module's own version or later", () => {
    assert.equal(
      absorbedByModules([{ ...error, operation: "list-cases" }], "2026-10-11", [module])[0]?.level,
      "error",
    );
    assert.equal(absorbedByModules([error], "2026-10-21", [module])[0]?.level, "error");
  });
});
