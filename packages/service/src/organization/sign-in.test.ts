import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, hasDatabase, isNotPermitted } from "../testing/harness.ts";

describe.skipIf(!hasDatabase())("how people sign in (SA-14)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ defaults: { require_sign_in_for_decisions: true } });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("states the deployment profile's rules, and changes nothing", async () => {
    const settings = await h.run("get-sign-in-settings", "admin", {});
    expect(settings).toEqual({
      provider: "oidc",
      issuer_host: "id.example.com",
      invitation_only: true,
      session_hours: 12,
      recent_sign_ins: { total: 0, multi_factor: 0 },
      decisions_need_sign_in: true,
      outside_participant_links: true,
    });
    await expect(h.run("get-sign-in-settings", "requester", {})).rejects.toSatisfy(isNotPermitted);
  });
});
