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
});
