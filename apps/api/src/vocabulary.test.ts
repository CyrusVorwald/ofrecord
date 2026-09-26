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

  it.skipIf(!hasDatabase())(
    "keeps banned words out of the emailed page with the upload form, its refusals, and its success",
    async () => {
      const t = await testApp({ harnessClock: true });
      try {
        const purchase = await t.harness.installPurchaseRequest();
        // Started by the Admin, so the requester is asked for the documents by email.
        await t.harness.run("start-case", "admin", {
          project_id: purchase.projectId,
          process_id: purchase.processId,
          intake_values: {
            amount: { amount: "800", currency: "USD" },
            vendor: "Vocabulary vendor",
            reason: "Chairs",
          },
        });
        await t.harness.drain();
        const message = (await t.harness.mailTo("requester")).find((m) =>
          m.text.includes("Vocabulary vendor"),
        );
        if (!message) throw new Error("No message to the requester.");
        const secret = t.harness.linkIn(message);
        const pattern = bannedPattern(bannedWords());
        const origin = new URL(t.profile.publicUrl).origin;
        const upload = (slug: string, file?: File) => {
          const body = new FormData();
          if (file) body.set("file", file);
          body.set("document_type_slug", slug);
          return t.app.request(`/email/${secret}/evidence`, {
            method: "POST",
            headers: { origin },
            body,
          });
        };
        const landing = await (await t.app.request(`/email/${secret}`)).text();
        expect(landing).toContain('enctype="multipart/form-data"');
        expect(findBannedWord(landing, pattern)).toBeNull();
        const pages = [
          [
            422,
            await upload("budget", new File(["Budget."], "budget.txt", { type: "text/plain" })),
          ],
          [400, await upload("quote")],
          [200, await upload("quote", new File(["Quote."], "quote.txt", { type: "text/plain" }))],
        ] as const;
        for (const [status, response] of pages) {
          expect(response.status).toBe(status);
          const text = await response.text();
          expect(text).toContain('enctype="multipart/form-data"');
          expect(findBannedWord(text, pattern), `${status}`).toBeNull();
        }
      } finally {
        await t.close();
      }
    },
  );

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
