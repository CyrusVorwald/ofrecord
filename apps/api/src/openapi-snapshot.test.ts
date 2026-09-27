import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OPENAPI_FILE, servedOpenApi, stableJson } from "./openapi-write.ts";

/** The served OpenAPI document is the committed one, so every contract change is reviewed as a diff. */
describe("OpenAPI snapshot", () => {
  it("matches apps/api/openapi.json", async () => {
    const served = stableJson(await servedOpenApi());
    const committed = readFileSync(OPENAPI_FILE, "utf8");
    expect(
      served === committed,
      "The served OpenAPI document differs from apps/api/openapi.json. Run `pnpm --filter @ofrecord/api openapi:write` and review the diff.",
    ).toBe(true);
  });
});
