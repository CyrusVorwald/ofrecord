import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSession } from "../auth/sessions.ts";
import {
  asOwner,
  createHarness,
  type Harness,
  hasDatabase,
  isNotPermitted,
} from "../testing/harness.ts";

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

  it("counts the last 30 days' sign-ins, their sessions long gone, and how many used more than one factor (runtime R2-16)", async () => {
    const signIn = async (methods: string[]) =>
      createSession(h.db, h.ports.ports.kms, {
        signedIn: await h.service.signIn({
          organizationSlug: h.slug,
          claims: { issuer: "https://idp.test", subject: "approver" },
        }),
        signIn: { methods, contextClass: null, at: h.clock.now() },
        channel: "web",
        now: h.clock.now(),
      });
    await signIn(["pwd", "mfa"]);
    await signIn(["pwd"]);
    h.clock.advance(20 * 24 * 3_600_000);
    // Maintenance deletes a session about a day after it expires.
    await asOwner(h, ["sessions"], sql`DELETE FROM sessions`);
    const settings = await h.run<{ recent_sign_ins: unknown }>("get-sign-in-settings", "admin", {});
    expect(settings.recent_sign_ins).toEqual({ total: 2, multi_factor: 1 });
  });
});
