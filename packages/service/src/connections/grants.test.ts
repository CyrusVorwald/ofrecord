import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { refreshTokenOf, sealToken } from "./grants.ts";

/**
 * A person's refresh token is sealed bound to its Organization and its own row besides the person,
 * provider, and purpose (static review N-seal): a sealed token copied to another row, or another
 * Organization's, does not open.
 */
describe.skipIf(!hasDatabase())("a sealed grant", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  it("opens only for the row and organization it was sealed for", async () => {
    const kms = h.deps.ports.kms;
    const row = {
      id: "0192aaaa-0000-7000-8000-000000000001",
      organization_id: h.organization.organizationId,
      provider: "microsoft",
    };
    const token_sealed = await sealToken(kms, "context", "actor-1", row, "refresh-1");
    expect(await refreshTokenOf(kms, "context", "actor-1", { ...row, token_sealed })).toBe(
      "refresh-1",
    );
    for (const other of [
      { ...row, id: "0192aaaa-0000-7000-8000-000000000002" },
      { ...row, organization_id: "0192aaaa-0000-7000-8000-0000000000ff" },
    ])
      await expect(
        refreshTokenOf(kms, "context", "actor-1", { ...other, token_sealed }),
      ).rejects.toThrow();
  });
});
