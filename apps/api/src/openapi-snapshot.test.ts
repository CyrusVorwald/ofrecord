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
});
