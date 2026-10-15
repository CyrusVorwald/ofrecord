import { Drafted } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { OPENAPI_FILE, servedOpenApi, stableJson } from "./openapi-write.ts";

/** The served OpenAPI document is the committed one, so every contract change is reviewed as a diff. */
describe("OpenAPI snapshot", () => {
  it("matches apps/api/openapi.json", async () => {
    await expect(
      stableJson(await servedOpenApi()),
      "The served OpenAPI document differs from apps/api/openapi.json. Run `pnpm --filter @ofrecord/api openapi:write` and review the diff.",
    ).toMatchFileSnapshot(OPENAPI_FILE);
  });

  it("resolves every reference it makes", async () => {
    const doc = await servedOpenApi();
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
  it("lets every nullable reference hold null", async () => {
    const pairs: string[] = [];
    JSON.stringify(await servedOpenApi(), (key, value) => {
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

  /** ADR 0017, section 8: a write answers with its result or a Draft, from the first API version. */
  it("lets every write answer with a Draft, and no read", async () => {
    const doc = (await servedOpenApi()) as {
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

  it("parses the Draft answer's body, its reasons a closed list", () => {
    const body = {
      draft: {
        id: "0192f0a0-0000-7000-8000-000000000001",
        operation: "create-share",
        confirmation: "Share Case 35 with Ferncliff Housing Alliance.",
        changes: ["Ferncliff Housing Alliance can read Case 35."],
        why: ["outside", "judge_escalated"],
        url: "https://reviews.example/drafts/0192f0a0-0000-7000-8000-000000000001",
        status: "open",
        reason: null,
      },
    };
    expect(Drafted.parse(body)).toEqual(body);
    expect(Drafted.safeParse({ draft: { ...body.draft, why: ["because"] } }).success).toBe(false);
  });
});
