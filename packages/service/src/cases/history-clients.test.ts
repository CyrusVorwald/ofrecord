import { channelWords } from "@ofrecord/schemas/channel-words";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { register } from "../oauth/clients.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * The case history names a connected client as the Organization's list names it (web-12b), as the
 * record history does with `client_name`: the sentence the server composes says it.
 */
describe.skipIf(!hasDatabase())("the case history's connected client", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    // A claim needs a pool of two: a pool of the approver alone offers none (only-you).
    await h.installPurchaseRequest();
    await h.grantRole("admin", "Approver");
  });
  afterAll(() => h?.close());

  it("get-case-history says the client by its name", async () => {
    const r = register({
      client_name: "Claude Code",
      redirect_uris: ["http://127.0.0.1:43999/cb45201"],
    });
    if (!r.ok) throw new Error("registration refused");
    const client = await h.run<{ channel: `mcp:${string}` }>("allow-oauth-client", "admin", {
      client_id: r.client.clientId,
    });
    const c = await h.purchaseToApproval();
    await h.runFull(
      "claim-assignment",
      "approver",
      { project_id: h.organization.projectId, case_id: c.case.id, requirement_id: "approval" },
      { channel: client.channel },
    );
    const { items } = await h.run<{ items: { channel: string; sentence: string }[] }>(
      "get-case-history",
      "admin",
      { project_id: h.organization.projectId, case_id: c.case.id },
    );
    const claimed = items.find((e) => e.channel === client.channel);
    const after = ` ${channelWords(client.channel, "Claude Code")}.`;
    expect(claimed?.sentence.slice(-after.length)).toBe(after);
  });
});
