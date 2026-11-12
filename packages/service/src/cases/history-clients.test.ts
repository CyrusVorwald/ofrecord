import { AuditBundle } from "@ofrecord/schemas";
import { channelWords } from "@ofrecord/schemas/channel-words";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBundle, packageBundle } from "../audit-package/bundle.ts";
import { timelineSentences } from "../audit-package/html.ts";
import { register } from "../oauth/clients.ts";
import { rows } from "../session/index.ts";
import { storedPackage, zipText } from "../testing/audit-scenario.ts";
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

  let channel: `mcp:${string}`;
  /** A case at its Approval, claimed through the allowed client. */
  const claimed = async () => {
    const c = await h.purchaseToApproval();
    await h.runFull(
      "claim-assignment",
      "approver",
      { project_id: h.organization.projectId, case_id: c.case.id, requirement_id: "approval" },
      { channel },
    );
    return c.case.id;
  };
  const bundleOf = (caseId: string) =>
    h.sql("admin", (tx) =>
      buildBundle(tx, { caseId, projectId: h.organization.projectId, asOf: new Date() }),
    );
  beforeAll(async () => {
    const r = register({
      client_name: "Claude Code",
      redirect_uris: ["http://127.0.0.1:43999/cb45201"],
    });
    if (!r.ok) throw new Error("registration refused");
    const client = await h.run<{ channel: `mcp:${string}` }>("allow-oauth-client", "admin", {
      client_id: r.client.clientId,
    });
    channel = client.channel;
  });

  it("get-case-history says the client by its name", async () => {
    const caseId = await claimed();
    const { items } = await h.run<{ items: { channel: string; sentence: string }[] }>(
      "get-case-history",
      "admin",
      { project_id: h.organization.projectId, case_id: caseId },
    );
    const entry = items.find((e) => e.channel === channel);
    const after = ` ${channelWords(channel, "Claude Code")}.`;
    expect(entry?.sentence.slice(-after.length)).toBe(after);
  });

  it("the bundle names each client a channel came through, once", async () => {
    const [a, b] = [await bundleOf(await claimed()), await bundleOf(await claimed())] as [
      AuditBundle,
      AuditBundle,
    ];
    const named = [{ channel, name: "Claude Code" }];
    expect(a.clients).toEqual(named);
    expect(packageBundle([a, b], null).clients).toEqual(named);
    expect(packageBundle([b, a], null).clients).toEqual(named);
  });

  it("the package's timeline says the client as get-case-history does", async () => {
    const caseId = await claimed();
    const bundle = await bundleOf(caseId);
    const { items } = await h.run<{ items: { id: string; channel: string; sentence: string }[] }>(
      "get-case-history",
      "admin",
      { project_id: h.organization.projectId, case_id: caseId, as_of: bundle.as_of },
    );
    const entry = items.find((e) => e.channel === channel);
    const said = timelineSentences(bundle).get(entry?.id ?? "")?.sentence;
    expect(said).toBe(entry?.sentence);
    const after = ` ${channelWords(channel, "Claude Code")}.`;
    expect(said?.slice(-after.length)).toBe(after);
  });

  it("get-case-history names the client an entry came through, and its event too", async () => {
    const caseId = await claimed();
    const { items } = await h.run<{
      items: { id: string; channel: string; client_name?: string | null }[];
    }>("get-case-history", "admin", { project_id: h.organization.projectId, case_id: caseId });
    const entry = items.find((e) => e.channel === channel);
    expect(entry?.client_name).toBe("Claude Code");
    expect(items[0]?.client_name).toBeNull();
    const payloads = await h.sql("admin", (tx) =>
      rows<{ payload: { id: string; client_name?: string | null } }>(
        tx,
        sql`SELECT payload FROM events WHERE type = 'case.command_applied' AND case_id = ${caseId} ORDER BY id`,
      ),
    );
    expect(payloads.find((p) => p.payload.id === entry?.id)?.payload.client_name).toBe(
      "Claude Code",
    );
  });

  it("a package made by the job lists the client", async () => {
    const caseId = await claimed();
    const project_id = h.organization.projectId;
    const asked = await h.run<{ id: string }>("generate-audit-package", "admin", {
      project_id,
      case_id: caseId,
      formats: ["json"],
    });
    await h.drain();
    const ready = await h.run<{ status: string; file_id: string | null }>(
      "get-audit-package",
      "admin",
      { project_id, audit_package_id: asked.id },
    );
    expect(ready.status).toBe("ready");
    const files = zipText(await storedPackage(h, ready.file_id));
    const bundle = AuditBundle.parse(JSON.parse(files["package.json"] as string));
    expect(bundle.clients).toEqual([{ channel, name: "Claude Code" }]);
  });
});
