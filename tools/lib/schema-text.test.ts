import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { documentation, schemaText, withoutDocumentation } from "../../apps/web/schema-text.ts";

const contractSource = `
const name = z.string().meta({ description: "A name, as written.", id: "Name" });
const note = z.string().describe("A " + "note.");
export const createThing = contract({
  name: "create-thing",
  kind: "write",
  input: z.strictObject({ name, description: z.string() }),
  description:
    "Creates a thing.",
});
export const measures = { cases: { name: "Cases", description: "Number of cases." } };
`;

describe("the contracts' documentation", () => {
  it("is found in a contract's call, .meta and .describe, and nowhere else", () => {
    assert.deepEqual(documentation(contractSource), [
      "A name, as written.",
      'A " + "note.',
      "Creates a thing.",
    ]);
  });

  it("is removed, leaving every schema, a field named description, and plain data as they were", () => {
    const out = withoutDocumentation(contractSource);
    assert.ok(out.includes('z.string().meta({ id: "Name" })'));
    assert.ok(out.includes("const note = z.string();"));
    assert.ok(out.includes("input: z.strictObject({ name, description: z.string() }),"));
    assert.ok(!out.includes("Creates a thing."));
    assert.ok(out.includes('description: "Number of cases."'));
  });

  it("is removed by the web build from the schemas package's sources alone", () => {
    const plugin = schemaText();
    const at = (path: string) => plugin.transform(contractSource, path)?.code;
    assert.ok(!at("/repo/packages/schemas/src/contracts/things.ts")?.includes("Creates a thing."));
    assert.equal(at("/repo/packages/schemas/src/things.test.ts"), undefined);
    assert.equal(at("/repo/apps/web/src/lib/things.ts"), undefined);
  });
});
