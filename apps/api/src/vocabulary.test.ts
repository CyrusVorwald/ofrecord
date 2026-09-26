import { createDb } from "@ofrecord/db";
import { bannedPattern, bannedWords, findBannedWord } from "@ofrecord/glossary";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";
import { hasDatabase, testApp } from "./testing/app.ts";

/** Generated documents count as user-facing: the OpenAPI output must not contain banned engine words. */
describe("vocabulary", () => {
  it("keeps banned words out of the OpenAPI document", async () => {
    const banned = bannedWords();
    const profile = await loadProfile({ name: "dev", env: {} });
    const { app } = createApp({ profile, db: createDb(profile.databaseUrl).db });
    const text = await (await app.request("/api/v1/openapi.json")).text();
    expect(banned.length).toBeGreaterThan(4);
    expect(findBannedWord(text, bannedPattern(banned))).toBeNull();
  });

  it.skipIf(!hasDatabase())("keeps banned words out of the emailed page", async () => {
    const t = await testApp({ harnessClock: true });
    try {
      await t.harness.purchaseToApproval();
      await t.harness.drain();
      const message = (await t.harness.mailTo("approver")).at(-1);
      if (!message) throw new Error("No message to the approver.");
      const secret = t.harness.linkIn(message);
      const pattern = bannedPattern(bannedWords());
      const landing = await (await t.app.request(`/email/${secret}`)).text();
      expect(landing).toContain('name="outcome"');
      expect(findBannedWord(landing, pattern)).toBeNull();
      const origin = new URL(t.profile.publicUrl).origin;
      const refused = await t.app.request(`/email/${secret}/decide`, {
        method: "POST",
        headers: { origin, "content-type": "application/x-www-form-urlencoded" },
        body: "outcome=Reject",
      });
      expect(refused.status).toBe(422);
      expect(findBannedWord(await refused.text(), pattern)).toBeNull();
    } finally {
      await t.close();
    }
  });

  it.skipIf(!hasDatabase())("keeps banned words out of every email sent", async () => {
    const t = await testApp({ harnessClock: true });
    try {
      const started = await t.harness.purchaseToApproval();
      await t.harness.drain();
      // A Return sends the requester a notice of its own.
      await t.harness.run("decide", "approver", {
        project_id: t.harness.organization.projectId,
        case_id: started.case.id,
        requirement_id: "approval",
        outcome: "Return",
        rationale: "Please attach a newer quote.",
      });
      await t.harness.drain();
      const people = ["admin", "requester", "reviewer", "approver"] as const;
      const sent = (await Promise.all(people.map((p) => t.harness.mailTo(p)))).flat();
      expect(sent.length).toBeGreaterThan(1);
      expect(sent.some((m) => /returned/i.test(m.subject))).toBe(true);
      const pattern = bannedPattern(bannedWords());
      for (const message of sent) {
        for (const part of [message.subject, message.text, message.html]) {
          expect(findBannedWord(part, pattern), message.subject).toBeNull();
        }
      }
    } finally {
      await t.close();
    }
  });
});
