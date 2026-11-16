import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";
import { partyFixture, subawardIntake } from "../testing/participants.ts";

/**
 * The findings that hold an outside client's 2a write for its person (ADR 0013, section 3), on the
 * paths the wave 5 static review found them missed: a Project's mode for a write that names its
 * subject by a Record (A1), a Party's people outside the Organization asked through a Record
 * reference (A3), and a Decision a Record's change sends back in a later job (A4).
 */

interface Drafted {
  draft: { id: string; status: string; why: string[] };
}
const mcp = { channel: "mcp:claude-code" as const };

describe.skipIf(!hasDatabase())("findings about a client's write", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h?.close());

  it("holds a Record's change to its Project's read only mode, though the input names no Project (A1)", async () => {
    const started = await h.startPurchase({ amount: "500", vendor: "Placed" });
    const projectId = h.organization.projectId;
    await h.run("set-permission-mode", "admin", {
      layer: "project",
      project_id: projectId,
      channel_kind: "mcp",
      modes: ["read_only"],
    });
    try {
      const refused = await failure(
        h.run(
          "update-record",
          "requester",
          { record_id: started.case.record_id, values: { vendor: "Elsewhere" } },
          mcp,
        ),
      );
      expect(refused.message).toBe("This client may only read.");
    } finally {
      await h.run("set-permission-mode", "admin", {
        layer: "project",
        project_id: projectId,
        channel_kind: "mcp",
        modes: [],
      });
    }
  });

  it("drafts a 2a write that carries free text, and rehearses and lets through one that is structured", async () => {
    const started = await h.startPurchase({ amount: "500", vendor: "Plain" });
    const worded = await h.runFull<Drafted>(
      "update-record",
      "requester",
      { record_id: started.case.record_id, values: { vendor: "Written by a model" } },
      mcp,
    );
    expect(worded.status).toBe(202);
    expect(worded.body.draft.why).toEqual(["text"]);
    const structured = await h.runFull(
      "update-record",
      "requester",
      { record_id: started.case.record_id, values: { amount: { amount: "600", currency: "USD" } } },
      mcp,
    );
    expect(structured.status).toBe(200);
  });

  it("drafts a 2a write whose rehearsal supersedes a Decision now, which no undo brings back", async () => {
    const started = await h.startPurchase({ amount: "30000", vendor: "Now" });
    const { quote } = await h.bindQuoteAndJustification(started.case.id);
    await h.decide("requester", started.case.id, "documents", "Submit");
    const next = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId: h.organization.projectId,
      documentId: quote.documentId,
    });
    const answer = await h.runFull<Drafted>(
      "add-evidence",
      "requester",
      {
        project_id: h.organization.projectId,
        case_id: started.case.id,
        kind: "document",
        document_version_id: next.versionIds.at(-1),
        requirement_id: "documents",
      },
      mcp,
    );
    expect(answer.status).toBe(202);
    expect(answer.body.draft.why).toEqual(["irreversible"]);
  });

  it("explains a decision at its Requirement's tier, as the write path decides it (N2)", async () => {
    const started = await h.startPurchase({ amount: "500", vendor: "Explained" });
    const explain = (requirement_id: string) =>
      h.run<{ effect: string; why: string[] }>("explain-permission", "requester", {
        operation: "decide",
        channel: "mcp",
        case_id: started.case.id,
        requirement_id,
      });
    expect(await explain("documents")).toMatchObject({ effect: "draft", why: ["command"] });
    expect(await explain("budget")).toMatchObject({ effect: "draft", why: ["judgement"] });
  });

  it("drafts a Record's change that a later re-evaluation would send an approval back for (A4)", async () => {
    const c = await h.purchaseToApproval({ vendor: "Later" });
    const answer = await h.runFull<Drafted>(
      "update-record",
      "requester",
      { record_id: c.case.record_id, values: { amount: { amount: "90000", currency: "USD" } } },
      mcp,
    );
    expect(answer.status).toBe(202);
    expect(answer.body.draft.why).toContain("irreversible");
  });

  it("refuses an App's start of a case that asks a Party's people outside the Organization (A3)", async () => {
    const f = await partyFixture(h);
    await f.invite(f.ferncliff, "jonah@ferncliff.example", "Jonah Whitlock");
    // A structured change to a Record someone outside was invited for reaches outside.
    const party = await h.runFull<Drafted>(
      "update-record",
      "admin",
      { record_id: f.ferncliff, values: { kind: { option_id: "organization" } } },
      mcp,
    );
    expect(party.status).toBe(202);
    expect(party.body.draft.why).toContain("outside");
    const installed = await h.run<{ client_id: string; client_secret: string }>(
      "install-app",
      "admin",
      {
        manifest: {
          slug: "grants-sync",
          name: "Grants sync",
          api_version: "2026-10-11",
          scopes: [{ operation: "start-case", purpose: "File each subaward." }],
        },
        project_ids: [f.projectId],
      },
    );
    const issued = await h.service.apps.issueToken({
      clientId: installed.client_id,
      clientSecret: installed.client_secret,
      audience: ["http://localhost:3000/oauth/token"],
    });
    if (!issued.ok) throw new Error(issued.description);
    const app = await h.service.apps.resolve(issued.tokens.access_token);
    if (!app) throw new Error("The token did not resolve.");
    const refused = await failure(
      h.run("start-case", app, {
        project_id: f.projectId,
        process_id: f.processId,
        intake_values: subawardIntake(f.ferncliff, h.clock.now()),
      }),
    );
    expect(refused.message).toBe(
      "Grants sync cannot do that here. It reaches someone outside the organization. A person can, or an administrator can allow it for Grants sync with a rule.",
    );
  });
});
