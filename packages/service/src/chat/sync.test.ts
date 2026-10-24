import type { ChatUser } from "@ofrecord/ports";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { recordingChat } from "../testing/recording-chat.ts";
import { sealConnect } from "./identities.ts";
import { queueCardSync } from "./queue.ts";

/**
 * A Case's card rewrite and the changes made while it runs (runtime audit R1-2): the job reads the
 * cards due when it starts, so a change committed while it calls the platform must queue another.
 */
describe.skipIf(!hasDatabase())("rewriting a Case's cards", () => {
  let h: Harness;
  const chat = recordingChat();
  const user: ChatUser = { tenantId: "tenant-sync", userId: "aad-sync", name: "Ada Approver" };

  beforeAll(async () => {
    h = await createHarness({ chat: { teams: chat } });
    await h.installPurchaseRequest();
    const approver = h.caller("approver");
    await h.run("connect-chat-identity", "approver", {
      token: await sealConnect(h.deps.ports.kms, {
        platform: "teams",
        user,
        conversation: { serviceUrl: "https://smba.example.test/teams/", conversationId: "a:sync" },
        now: h.clock.now(),
        provenFor: approver.actor.id,
      }),
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  it("rewrites a copy changed while the rewrite job was calling the platform, with a rewrite queued behind it", async () => {
    const started = await h.purchaseToApproval({ vendor: "Changed mid-sync" });
    await h.drain();
    expect(chat.sent.length).toBeGreaterThan(0);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reached!: () => void;
    const calling = new Promise<void>((resolve) => (reached = resolve));
    const update = chat.update;
    chat.update = async (...args) => {
      reached();
      await gate;
      return update(...args);
    };
    try {
      await h.decide("approver", started.case.id, "approval", "Approve");
      const draining = h.drain();
      await calling;
      // A change committed while the job is in the platform: a job after this one must draw it.
      await h.sql("system", async (tx) => {
        await tx.execute(
          sql`UPDATE chat_cards SET revision = revision + 1 WHERE case_id = ${started.case.id}`,
        );
        await queueCardSync(
          tx,
          {
            organizationId: h.organization.organizationId,
            actorId: h.people.admin.id,
            now: h.clock.now(),
          },
          started.case.id,
        );
      });
      release();
      await draining;
    } finally {
      chat.update = update;
    }
    const behind = await h.sql("system", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM chat_cards WHERE case_id = ${started.case.id} AND rendered_revision < revision`,
      ),
    );
    expect(behind).toEqual([]);
  });
});
